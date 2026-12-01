package com.cmpt276group18.audio_project.collaboration;

import java.security.Principal;
import java.time.Instant;
import java.util.Set;
import java.util.UUID;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.dao.OptimisticLockingFailureException;
import org.springframework.messaging.handler.annotation.DestinationVariable;
import org.springframework.messaging.handler.annotation.Header;
import org.springframework.messaging.handler.annotation.MessageExceptionHandler;
import org.springframework.messaging.handler.annotation.MessageMapping;
import org.springframework.messaging.simp.SimpMessagingTemplate;
import org.springframework.messaging.simp.SimpMessageHeaderAccessor;
import org.springframework.messaging.simp.SimpMessageType;
import org.springframework.messaging.simp.annotation.SendToUser;
import org.springframework.stereotype.Controller;

import com.cmpt276group18.audio_project.models.projects.Project;
import com.cmpt276group18.audio_project.service.ProjectService;
import com.cmpt276group18.audio_project.service.ProjectService.ProjectAccessException;
import com.cmpt276group18.audio_project.service.ProjectService.ProjectNotFoundException;
import com.cmpt276group18.audio_project.service.ProjectService.ProjectVersionConflictException;

@Controller
public class ProjectSyncController {
    private static final Logger LOG = LoggerFactory.getLogger(ProjectSyncController.class);
    private static final Set<String> ALLOWED_MUTATION_TYPES = Set.of(
            "NOTES_SYNC",
            "TRACKS_SYNC",
            "AUDIO_SYNC",
            "SETTINGS_SYNC",
            "INSTRUMENTS_SYNC",
            "FULL_SYNC"
    );

    private final SimpMessagingTemplate messagingTemplate;
    private final ProjectService projectService;

    public ProjectSyncController(SimpMessagingTemplate messagingTemplate, ProjectService projectService) {
        this.messagingTemplate = messagingTemplate;
        this.projectService = projectService;
    }

    @MessageMapping("/projects/{projectId}/sync")
    public void synchronize(@DestinationVariable UUID projectId,
                            ProjectSyncRequest request,
                            @Header("simpSessionId") String sessionId,
                            Principal principal) {
        if (principal == null) {
            throw new ProjectAccessException("Login required");
        }
        Integer userId = Integer.valueOf(principal.getName());

        if (request == null || request.type() == null) {
            sendPrivate(sessionId, new ProjectSyncEvent(
                    projectId, userId, null, null, "ERROR", null,
                    null, null, null, null, "Invalid sync message", Instant.now().toEpochMilli()));
            return;
        }

        if ("REQUEST_STATE".equals(request.type())) {
            var state = projectService.readState(projectId, userId).orElse(null);
            if (state == null) {
                sendPrivate(sessionId, new ProjectSyncEvent(projectId, userId, null,
                        request.clientId(), "ERROR", request.targetId(), null, null, null,
                        null, "Project access unavailable", Instant.now().toEpochMilli()));
                return;
            }
            Project project = state.project();
            boolean current = project.getVersion().equals(request.baseRevision());
            sendPrivate(sessionId, new ProjectSyncEvent(
                    project.getId(), userId, null, request.clientId(), "STATE_SNAPSHOT",
                    request.targetId(), project.getVersion(), project.getName(),
                    state.role(), current ? null : project.getProjectData(), null, Instant.now().toEpochMilli()));
            return;
        }

        if (!ALLOWED_MUTATION_TYPES.contains(request.type())) {
            sendPrivate(sessionId, new ProjectSyncEvent(
                    projectId, userId, null, request.clientId(), "ERROR", request.targetId(),
                    null, null, null, null, "Unsupported change type: " + request.type(),
                    Instant.now().toEpochMilli()));
            return;
        }

        long received = System.currentTimeMillis();
        long start = System.nanoTime();
        var trace = request.trace();
        String traceId = trace != null && trace.id() != null && trace.id().matches("[a-f0-9-]{36}") ? trace.id() : null;
        Double senderStart = traceId == null ? null : trace.estimatedServerStart();
        if (senderStart != null && (!Double.isFinite(senderStart) || Math.abs(received - senderStart) > 30000)) {
            senderStart = null;
        }
        Project updated;
        try {
            updated = projectService.applySync(
                    projectId,
                    userId,
                    request.name(),
                    request.snapshot(),
                    request.baseRevision());

        } catch (ProjectVersionConflictException | OptimisticLockingFailureException conflict) {
            var timing = timing(traceId, senderStart, received, elapsed(start), start);
            Project current = projectService.findReadable(projectId, userId).orElse(null);
            if (current == null) {
                sendPrivate(sessionId, new ProjectSyncEvent(projectId, userId, null, request.clientId(),
                        "ERROR", request.targetId(), null, null, "ACCESS_DENIED", null,
                        "Project access unavailable", Instant.now().toEpochMilli(), timing));
                return;
            }
            sendPrivate(sessionId, new ProjectSyncEvent(
                    current.getId(),
                    userId,
                    projectService.displayName(userId),
                    request.clientId(),
                    "CONFLICT",
                    request.targetId(),
                    current.getVersion(),
                    current.getName(),
                    null,
                    current.getProjectData(),
                    conflict.getMessage(),
                    Instant.now().toEpochMilli(), timing));
            return;
        } catch (ProjectAccessException | ProjectNotFoundException | IllegalArgumentException denied) {
            sendPrivate(sessionId, new ProjectSyncEvent(projectId, userId, null, request.clientId(),
                    "ERROR", request.targetId(), null, null,
                    denied instanceof IllegalArgumentException ? null : "ACCESS_DENIED",
                    null, denied.getMessage(), Instant.now().toEpochMilli(),
                    timing(traceId, senderStart, received, elapsed(start), start)));
            return;
        }

        // A transport error after commit must not turn a saved edit into a rejection.
        double databaseMs = elapsed(start);
        if (traceId != null) {
            try {
                sendPrivate(sessionId, new ProjectSyncEvent(projectId, userId, null, request.clientId(),
                        "ACK", request.targetId(), updated.getVersion(), updated.getName(), null, null,
                        null, Instant.now().toEpochMilli(), timing(traceId, senderStart, received, databaseMs, start)));
            } catch (RuntimeException deliveryFailure) {
                LOG.warn("Project revision {} acknowledgement failed, trace {}", updated.getVersion(), traceId);
            }
        }
        try {
            broadcast(updated, userId, request.clientId(), request.type(), request.targetId(), request.payload(),
                    traceId, senderStart, received, databaseMs, start);
        } catch (RuntimeException deliveryFailure) {
            LOG.warn("Project revision {} broadcast failed, trace {}", updated.getVersion(), traceId);
        }
    }

    @MessageExceptionHandler({ProjectAccessException.class, ProjectNotFoundException.class, IllegalArgumentException.class})
    @SendToUser(value = "/queue/sync", broadcast = false)
    public ProjectSyncEvent handleSyncException(Exception exception, Principal principal) {
        Integer userId = principal != null ? Integer.valueOf(principal.getName()) : null;
        return new ProjectSyncEvent(
                null, userId, null, null, "ERROR", null,
                null, null, null, null, exception.getMessage(), Instant.now().toEpochMilli());
    }

    public void broadcastRestSave(Project project, Integer userId, String clientId) {
        broadcast(project, userId, clientId, "REST_SYNC", null, null, null, null, 0, 0, 0);
    }

    private void broadcast(Project project, Integer userId, String clientId, String type, String targetId, Object payload,
                           String traceId, Double senderStart, long received, double databaseMs, long start) {
        String username = projectService.displayName(userId);
        var timing = timing(traceId, senderStart, received, databaseMs, start);
        messagingTemplate.convertAndSend("/topic/projects/" + project.getId(),
                new ProjectSyncEvent(project.getId(), userId, username, clientId,
                        type, targetId, project.getVersion(), project.getName(), payload,
                        project.getProjectData(), null, Instant.now().toEpochMilli(), timing));
    }

    private static double elapsed(long start) {
        return (System.nanoTime() - start) / 1e6;
    }

    private static ProjectSyncEvent.Timing timing(String traceId, Double senderStart, long received,
                                                   double databaseMs, long start) {
        return traceId == null ? null : new ProjectSyncEvent.Timing(traceId, senderStart, received, databaseMs, elapsed(start));
    }

    private void sendPrivate(String sessionId, ProjectSyncEvent event) {
        // Match the destination to the server-derived session header so Spring resolves
        // one subscription, including when the same user has several tabs open.
        var headers = SimpMessageHeaderAccessor.create(SimpMessageType.MESSAGE);
        headers.setSessionId(sessionId);
        headers.setLeaveMutable(true);
        messagingTemplate.convertAndSendToUser(sessionId, "/queue/sync", event, headers.getMessageHeaders());
    }
}
