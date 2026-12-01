package com.cmpt276group18.audio_project.collaboration;

import java.lang.reflect.Type;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.UUID;
import java.util.Optional;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;

import jakarta.servlet.http.HttpSession;

import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.boot.autoconfigure.ImportAutoConfiguration;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.boot.tomcat.autoconfigure.servlet.TomcatServletWebServerAutoConfiguration;
import org.springframework.boot.webmvc.autoconfigure.DispatcherServletAutoConfiguration;
import org.springframework.boot.webmvc.autoconfigure.WebMvcAutoConfiguration;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.Import;
import org.springframework.messaging.converter.JacksonJsonMessageConverter;
import org.springframework.messaging.Message;
import org.springframework.messaging.MessageChannel;
import org.springframework.messaging.MessageHandler;
import org.springframework.messaging.simp.SimpMessageHeaderAccessor;
import org.springframework.messaging.simp.SimpMessageType;
import org.springframework.messaging.simp.broker.SimpleBrokerMessageHandler;
import org.springframework.messaging.simp.stomp.StompFrameHandler;
import org.springframework.messaging.simp.stomp.StompHeaders;
import org.springframework.messaging.simp.stomp.StompSession;
import org.springframework.messaging.simp.stomp.StompSessionHandlerAdapter;
import org.springframework.messaging.simp.user.UserDestinationResolver;
import org.springframework.messaging.support.MessageBuilder;
import org.springframework.messaging.support.ExecutorChannelInterceptor;
import org.springframework.messaging.support.ExecutorSubscribableChannel;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.socket.WebSocketHttpHeaders;
import org.springframework.web.socket.client.standard.StandardWebSocketClient;
import org.springframework.web.socket.messaging.WebSocketStompClient;

import com.cmpt276group18.audio_project.controller.UserManagementController;
import com.cmpt276group18.audio_project.models.projects.Project;
import com.cmpt276group18.audio_project.models.projects.ProjectCollaborator;
import com.cmpt276group18.audio_project.models.projects.ProjectCollaboratorRepository;
import com.cmpt276group18.audio_project.models.projects.ProjectRepository;
import com.cmpt276group18.audio_project.models.projects.ProjectRole;
import com.cmpt276group18.audio_project.models.usermanagement.UserRepository;
import com.cmpt276group18.audio_project.service.ProjectService;

import static org.awaitility.Awaitility.await;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.Mockito.clearInvocations;
import static org.mockito.Mockito.mockingDetails;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

@SpringBootTest(classes = ProjectWebSocketIntegrationTest.Server.class,
        webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT,
        properties = {"server.address=127.0.0.1", "server.forward-headers-strategy=framework",
                "spring.config.location=optional:classpath:/websocket-test.properties"})
class ProjectWebSocketIntegrationTest {
    @Configuration(proxyBeanMethods = false)
    @ImportAutoConfiguration({TomcatServletWebServerAutoConfiguration.class,
            DispatcherServletAutoConfiguration.class, WebMvcAutoConfiguration.class})
    @Import({WebSocketConfig.class, ProjectChannelInterceptor.class, ProjectSyncController.class,
            ProjectService.class, ProjectPresence.class, TestSessions.class})
    static class Server {}

    @RestController
    static class TestSessions {
        @GetMapping("/test-session/{user}")
        String create(@PathVariable int user, HttpSession session) {
            session.setAttribute(UserManagementController.SESSION_USER_ID, user);
            return "test session";
        }
    }

    @LocalServerPort int port;
    @MockitoBean ProjectRepository projects;
    @MockitoBean ProjectCollaboratorRepository collaborators;
    @MockitoBean UserRepository users;
    @Autowired SimpleBrokerMessageHandler broker;
    @Autowired UserDestinationResolver userDestinations;
    @Autowired ProjectSyncController syncController;
    @Autowired @Qualifier("clientOutboundChannel") ExecutorSubscribableChannel outbound;

    @Test
    void editorUpdatesReachViewerAndViewerCanOnlyRequestState() throws Exception {
        Project project = new Project("Song", 42, "{}");
        UUID id = UUID.randomUUID();
        ReflectionTestUtils.setField(project, "id", id);
        ReflectionTestUtils.setField(project, "version", 1L);
        when(projects.findById(id)).thenReturn(Optional.of(project));
        when(collaborators.findByProjectIdAndUserId(id, 42))
                .thenReturn(Optional.of(new ProjectCollaborator(id, 42, ProjectRole.EDITOR, null)));
        when(collaborators.findByProjectIdAndUserId(id, 43))
                .thenReturn(Optional.of(new ProjectCollaborator(id, 43, ProjectRole.VIEWER, null)));
        when(collaborators.findByProjectIdAndUserId(id, 44))
                .thenReturn(Optional.of(new ProjectCollaborator(id, 44, ProjectRole.EDITOR, null)));
        when(projects.saveAndFlush(project)).thenAnswer(invocation -> {
            ReflectionTestUtils.setField(project, "version", project.getVersion() + 1);
            return project;
        });

        var client = newClient();
        try {
            StompSession editor = connect(client, sessionCookie(42), localOrigin(), null);
            StompSession viewer = connect(client, sessionCookie(43), localOrigin(), null);
            StompSession secondEditor = connect(client, sessionCookie(44), localOrigin(), null);
            var viewerReplies = new EventQueue();
            var updates = new EventQueue();
            viewer.subscribe("/user/queue/sync", viewerReplies);
            String topic = "/topic/projects/" + id;
            viewer.subscribe(topic, updates);
            var editorUpdates = new EventQueue();
            var secondEditorUpdates = new EventQueue();
            editor.subscribe(topic, editorUpdates);
            secondEditor.subscribe(topic, secondEditorUpdates);
            // The simple broker does not send subscription receipts. Wait until both
            // subscriptions are registered before publishing requests and updates.
            await().atMost(Duration.ofSeconds(5)).until(() ->
                    broker.getSubscriptionRegistry().findSubscriptions(messageFor(topic)).size() == 3 && hasPrivateSubscription(43));

            String sync = "/app/projects/" + id + "/sync";
            viewer.send(sync, new ProjectSyncRequest("viewer", "REQUEST_STATE",
                    null, null, null, null, null));
            assertEquals("STATE_SNAPSHOT", viewerReplies.next().type());
            viewer.send(sync, new ProjectSyncRequest("viewer", "REQUEST_STATE",
                    "state-1", 1L, null, null, null));
            var upToDate = viewerReplies.next();
            assertEquals("state-1", upToDate.targetId());
            assertEquals(null, upToDate.snapshot());

            String traceId = UUID.randomUUID().toString();
            editor.send(sync, new ProjectSyncRequest("editor", "NOTES_SYNC",
                    "note-1", 1L, "Song", null, "{\"notes\":[]}",
                    new ProjectSyncRequest.Trace(traceId, (double) System.currentTimeMillis())));
            ProjectSyncEvent event = updates.next();
            assertEquals("NOTES_SYNC", event.type());
            assertEquals(2L, event.revision());
            assertEquals(traceId, event.timing().id());
            assertTrue(event.timing().databaseMs() >= 0);
            assertTrue(event.timing().serverMs() >= event.timing().databaseMs());
            assertEquals("{\"notes\":[]}", event.snapshot());
            viewer.send(sync, new ProjectSyncRequest("viewer", "REQUEST_STATE",
                    "state-2", 1L, null, null, null));
            var replay = viewerReplies.next();
            assertEquals("state-2", replay.targetId());
            assertEquals(2L, replay.revision());
            assertEquals(event.snapshot(), replay.snapshot());

            viewer.send(sync, new ProjectSyncRequest("viewer", "NOTES_SYNC",
                    "note-2", 2L, "Song", null, "{}"));
            ProjectSyncEvent rejection = viewerReplies.next();
            assertEquals("ERROR", rejection.type());
            assertEquals("Viewer access is read-only", rejection.error());
            verify(projects, times(1)).saveAndFlush(project);
            assertEquals(2L, editorUpdates.next().revision());
            assertEquals(2L, secondEditorUpdates.next().revision());

            when(collaborators.findByProjectIdAndUserId(id, 43)).thenReturn(Optional.empty());
            secondEditor.send(sync, new ProjectSyncRequest("editor-2", "NOTES_SYNC",
                    "note-3", 2L, "Song", null, "{\"notes\":[3]}"));
            assertEquals(3L, editorUpdates.next().revision());
            assertEquals(3L, secondEditorUpdates.next().revision());

            syncController.broadcastRestSave(project, 42, "rest-client");
            assertEquals("REST_SYNC", editorUpdates.next().type());
            assertEquals("REST_SYNC", secondEditorUpdates.next().type());
            assertEquals(null, updates.events.poll(300, TimeUnit.MILLISECONDS));
            verify(projects, times(2)).saveAndFlush(project);
            secondEditor.disconnect();
            viewer.disconnect();
            editor.disconnect();
        } finally {
            client.stop();
        }
    }

    @Test
    void privateRepliesReachTheRequestingTabWhenBothTabsUseTheSameAccount() throws Exception {
        UUID id = UUID.randomUUID();
        var project = new Project("Song", 81, "{}");
        ReflectionTestUtils.setField(project, "id", id);
        ReflectionTestUtils.setField(project, "version", 0L);
        when(projects.findById(id)).thenReturn(Optional.of(project));
        when(collaborators.findByProjectIdAndUserId(id, 81))
                .thenReturn(Optional.of(new ProjectCollaborator(id, 81, ProjectRole.OWNER, null)));
        var client = newClient();
        try {
            String cookie = sessionCookie(81);
            var first = connect(client, cookie, localOrigin(), null);
            var second = connect(client, cookie, localOrigin(), null);
            var firstReplies = new EventQueue();
            var secondReplies = new EventQueue();
            first.subscribe("/user/queue/sync", firstReplies);
            second.subscribe("/user/queue/sync", secondReplies);
            await().atMost(Duration.ofSeconds(5)).until(() -> {
                var targets = userDestinations.resolveDestination(messageFor("/user/81/queue/sync"));
                return targets != null && targets.getTargetDestinations().size() == 2 &&
                        targets.getTargetDestinations().stream().allMatch(this::hasSubscription);
            });
            String sync = "/app/projects/" + id + "/sync";
            first.send(sync, new ProjectSyncRequest("tab-one", "REQUEST_STATE", "state-1", null, null, null, null));
            second.send(sync, new ProjectSyncRequest("tab-two", "REQUEST_STATE", "state-1", null, null, null, null));
            assertEquals("tab-one", firstReplies.next().clientId());
            assertEquals("tab-two", secondReplies.next().clientId());
            assertEquals(null, firstReplies.events.poll(150, TimeUnit.MILLISECONDS));
            assertEquals(null, secondReplies.events.poll(150, TimeUnit.MILLISECONDS));
            first.disconnect();
            second.disconnect();
        } finally {
            client.stop();
        }
    }

    @Test
    void ownerAndEditorExchangeOneHundredPairsAndContinueUnderCursorTraffic() throws Exception {
        UUID id = UUID.randomUUID();
        var project = new Project("Song", 61, "{\"notes\":[]}");
        ReflectionTestUtils.setField(project, "id", id);
        ReflectionTestUtils.setField(project, "version", 0L);
        when(projects.findById(id)).thenReturn(Optional.of(project));
        when(collaborators.findByProjectIdAndUserId(id, 61))
                .thenReturn(Optional.of(new ProjectCollaborator(id, 61, ProjectRole.OWNER, null)));
        when(collaborators.findByProjectIdAndUserId(id, 62))
                .thenReturn(Optional.of(new ProjectCollaborator(id, 62, ProjectRole.EDITOR, 61)));
        when(projects.saveAndFlush(project)).thenAnswer(invocation -> {
            ReflectionTestUtils.setField(project, "version", project.getVersion() + 1);
            return project;
        });
        String topic = "/topic/projects/" + id;
        String endpoint = "/app/projects/" + id;
        String ownerCookie = sessionCookie(61);
        String editorCookie = sessionCookie(62);
        var client = newClient();
        var queueProbe = new OutboundQueueProbe(topic);
        outbound.addInterceptor(queueProbe);
        try {
            var owner = connect(client, ownerCookie, localOrigin(), null);
            var editor = connect(client, editorCookie, localOrigin(), null);
            var ownerUpdates = new EventQueue();
            var editorUpdates = new EventQueue();
            var ownerReplies = new EventQueue();
            var editorReplies = new EventQueue();
            owner.subscribe(topic, ownerUpdates);
            editor.subscribe(topic, editorUpdates);
            owner.subscribe("/user/queue/sync", ownerReplies);
            editor.subscribe("/user/queue/sync", editorReplies);
            var ownerPresence = presenceQueue(owner, topic + "/presence");
            var editorPresence = presenceQueue(editor, topic + "/presence");
            await().atMost(Duration.ofSeconds(5)).until(() ->
                    broker.getSubscriptionRegistry().findSubscriptions(messageFor(topic)).size() == 2 &&
                    broker.getSubscriptionRegistry().findSubscriptions(messageFor(topic + "/presence")).size() == 2 &&
                    hasPrivateSubscription(61) && hasPrivateSubscription(62));
            for (var session : List.of(owner, editor)) {
                session.send(endpoint + "/presence", new ProjectPresence.Update("JOIN", null, "piano", null,
                        null, List.of(), List.of(), null, null));
                assertNotNull(ownerPresence.poll(5, TimeUnit.SECONDS));
                assertNotNull(editorPresence.poll(5, TimeUnit.SECONDS));
            }

            List<Double> editLatency = new ArrayList<>();
            long revision = 0;
            for (int i = 0; i < 100; i++) {
                editLatency.add(exchange(owner, "owner", endpoint, revision++, ownerReplies, ownerUpdates, editorUpdates));
                editLatency.add(exchange(editor, "editor", endpoint, revision++, editorReplies, ownerUpdates, editorUpdates));
            }

            clearInvocations(collaborators);
            int seconds = Integer.getInteger("jukebox.collaboration.stressSeconds", 3);
            var cursorLatency = new ArrayList<Double>();
            var stateLatency = new ArrayList<Double>();
            long started = System.nanoTime();
            for (int i = 0; i < seconds * 18; i++) {
                long remaining = started + i * 1_000_000_000L / 18 - System.nanoTime();
                if (remaining > 0) TimeUnit.NANOSECONDS.sleep(remaining);
                long sent = System.nanoTime();
                boolean switchTrack = i % 18 == 0;
                var update = new ProjectPresence.Update(switchTrack ? "STATE" : "POINTER", null,
                        "piano", switchTrack ? "track-" + i : null, new ProjectPresence.Pointer(i, 60, null, null),
                        switchTrack ? List.of() : null, switchTrack ? List.of() : null, null, null);
                owner.send(endpoint + "/presence", update);
                editor.send(endpoint + "/presence", update);
                if (switchTrack) {
                    editLatency.add(exchange(owner, "owner", endpoint, revision++, ownerReplies, ownerUpdates, editorUpdates));
                    editLatency.add(exchange(editor, "editor", endpoint, revision++, editorReplies, ownerUpdates, editorUpdates));
                    long requestStart = System.nanoTime();
                    editor.send(endpoint + "/sync", new ProjectSyncRequest("editor", "REQUEST_STATE",
                            "state-" + i, revision, null, null, null));
                    assertEquals(revision, editorReplies.next().revision());
                    stateLatency.add((System.nanoTime() - requestStart) / 1e6);
                }
                for (int delivery = 0; delivery < 2; delivery++) {
                    assertNotNull(ownerPresence.poll(5, TimeUnit.SECONDS));
                    assertNotNull(editorPresence.poll(5, TimeUnit.SECONDS));
                }
                cursorLatency.add((System.nanoTime() - sent) / 1e6);
            }
            long authorizations = mockingDetails(collaborators).getInvocations().stream()
                    .filter(call -> call.getMethod().getName().equals("findByProjectIdAndUserId")).count();
            long uncachedLookups = seconds * (2 * 18 * 3 + 2 * 3 + 1);
            assertTrue(authorizations < uncachedLookups * 0.8,
                    "Pointer fan-out should reuse short recipient grants, got " + authorizations);
            System.out.printf(Locale.ROOT,
                    "Owner/Editor STOMP: %.1fs, %d presence sends, %d role lookups (same workload uncached: %d)%n",
                    (System.nanoTime() - started) / 1e9, cursorLatency.size() * 2, authorizations, uncachedLookups);
            latency("edit delivery", editLatency);
            latency("presence pair delivery", cursorLatency);
            latency("state request", stateLatency);
            latency("project outbound queue", new ArrayList<>(queueProbe.delays));

            long base = revision;
            owner.send(endpoint + "/sync", mutation("owner", base));
            long accepted = ownerUpdates.next().revision();
            // Both requests carry the original base. The mocked repository cannot simulate a JPA race.
            editor.send(endpoint + "/sync", mutation("editor", base));
            assertEquals(base + 1, accepted);
            assertEquals(accepted, editorUpdates.next().revision());
            assertEquals("ACK", ownerReplies.next().type());
            assertEquals("CONFLICT", editorReplies.next().type());
            editor.disconnect();
            owner.send(endpoint + "/sync", mutation("owner", accepted));
            long offlineRevision = ownerReplies.next().revision();
            assertEquals(accepted + 1, offlineRevision);
            assertEquals(offlineRevision, ownerUpdates.next().revision());
            var reopened = connect(client, editorCookie, localOrigin(), null);
            var reopenedReplies = new EventQueue();
            var reopenedUpdates = new EventQueue();
            reopened.subscribe("/user/queue/sync", reopenedReplies);
            reopened.subscribe(topic, reopenedUpdates);
            await().atMost(Duration.ofSeconds(5)).until(() -> hasPrivateSubscription(62) &&
                    broker.getSubscriptionRegistry().findSubscriptions(messageFor(topic)).size() == 2);
            reopened.send(endpoint + "/sync", new ProjectSyncRequest("reopened", "REQUEST_STATE",
                    "state-1", null, null, null, null));
            var state = reopenedReplies.next();
            assertEquals(offlineRevision, state.revision());
            assertEquals(project.getProjectData(), state.snapshot());
            exchange(reopened, "reopened", endpoint, offlineRevision, reopenedReplies, ownerUpdates, reopenedUpdates);
            reopened.disconnect();
            owner.disconnect();
        } finally {
            outbound.removeInterceptor(queueProbe);
            client.stop();
        }
    }

    private static class OutboundQueueProbe implements ExecutorChannelInterceptor {
        private final String topic;
        private final ConcurrentHashMap<Message<?>, Long> submission = new ConcurrentHashMap<>();
        private final LinkedBlockingQueue<Double> delays = new LinkedBlockingQueue<>();

        OutboundQueueProbe(String topic) {
            this.topic = topic;
        }

        @Override
        public Message<?> preSend(Message<?> message, MessageChannel channel) {
            String destination = SimpMessageHeaderAccessor.getDestination(message.getHeaders());
            if (topic.equals(destination) || (topic + "/presence").equals(destination)) {
                submission.put(message, System.nanoTime());
            }
            return message;
        }

        @Override
        public Message<?> beforeHandle(Message<?> message, MessageChannel channel, MessageHandler handler) {
            Long started = submission.remove(message);
            if (started != null) delays.add((System.nanoTime() - started) / 1e6);
            return message;
        }
    }

    private static ProjectSyncRequest mutation(String actor, long base) {
        return new ProjectSyncRequest(actor, "NOTES_SYNC", "note", base, "Song", null,
                "{\"notes\":[\"" + actor + "-" + base + "\"]}",
                new ProjectSyncRequest.Trace(UUID.randomUUID().toString(), null));
    }

    private static double exchange(StompSession sender, String actor, String endpoint, long base,
                                   EventQueue replies, EventQueue ownerUpdates, EventQueue editorUpdates) throws Exception {
        var request = mutation(actor, base);
        long start = System.nanoTime();
        sender.send(endpoint + "/sync", request);
        var ack = replies.next();
        assertEquals("ACK", ack.type());
        assertEquals(request.trace().id(), ack.timing().id());
        assertEquals(base + 1, ack.revision());
        assertEquals(request.snapshot(), ownerUpdates.next().snapshot());
        assertEquals(request.snapshot(), editorUpdates.next().snapshot());
        return (System.nanoTime() - start) / 1e6;
    }

    private static void latency(String operation, List<Double> samples) {
        samples.sort(Double::compareTo);
        System.out.printf(Locale.ROOT, "Loopback %s ms n=%d p50=%.2f p95=%.2f max=%.2f%n", operation,
                samples.size(), samples.get((samples.size() - 1) / 2),
                samples.get((int) Math.ceil(samples.size() * .95) - 1), samples.getLast());
    }

    @Test
    void handshakeRequiresSessionAndSameOriginIncludingForwardedHttps() throws Exception {
        var client = newClient();
        try {
            String cookie = sessionCookie(42);
            assertThrows(ExecutionException.class,
                    () -> connect(client, null, localOrigin(), null));
            assertThrows(ExecutionException.class,
                    () -> connect(client, cookie, "https://unrelated.example", null));
            StompSession forwarded = connect(client, cookie, "https://jukebox.example",
                    "proto=https;host=jukebox.example");
            assertTrue(forwarded.isConnected());
            forwarded.disconnect();
            StompSession reconnected = connect(client, cookie, "https://jukebox.example",
                    "proto=https;host=jukebox.example");
            assertTrue(reconnected.isConnected());
            reconnected.disconnect();
        } finally {
            client.stop();
        }
    }

    @Test
    void presenceSharesRosterWithoutSavingAndRevokedSessionsStopReceiving() throws Exception {
        UUID id = UUID.randomUUID();
        var owner = new ProjectCollaborator(id, 51, ProjectRole.OWNER, null);
        var viewer = new ProjectCollaborator(id, 52, ProjectRole.VIEWER, null);
        when(collaborators.findByProjectIdAndUserId(id, 51)).thenReturn(Optional.of(owner));
        when(collaborators.findByProjectIdAndUserId(id, 52)).thenReturn(Optional.of(viewer));
        when(users.findById(51)).thenReturn(Optional.of(new com.cmpt276group18.audio_project.models.usermanagement.UserInfo(
                "Session Owner", "fixture", "owner@example.test")));
        when(users.findById(52)).thenReturn(Optional.of(new com.cmpt276group18.audio_project.models.usermanagement.UserInfo(
                "Session Viewer", "fixture", "viewer@example.test")));
        String topic = "/topic/projects/" + id + "/presence";
        String endpoint = "/app/projects/" + id + "/presence";
        var client = newClient();
        try {
            var first = connect(client, sessionCookie(51), localOrigin(), null);
            var second = connect(client, sessionCookie(52), localOrigin(), null);
            var tab = connect(client, sessionCookie(51), localOrigin(), null);
            var firstFrames = presenceQueue(first, topic);
            var secondFrames = presenceQueue(second, topic);
            var tabFrames = presenceQueue(tab, topic);
            await().atMost(Duration.ofSeconds(5)).until(() ->
                    broker.getSubscriptionRegistry().findSubscriptions(messageFor(topic)).size() == 3);
            var joins = java.util.List.of(first, second, tab);
            for (int i = 0; i < joins.size(); i++) {
                joins.get(i).send(endpoint, new ProjectPresence.Update("JOIN", "join-" + i, "piano",
                        "piano", null, java.util.List.of("note"), java.util.List.of(), null, null));
                var frame = firstFrames.poll(5, TimeUnit.SECONDS);
                assertNotNull(frame);
                assertEquals(i + 1, frame.roster().size());
                assertEquals(frame, secondFrames.poll(5, TimeUnit.SECONDS));
                assertEquals(frame, tabFrames.poll(5, TimeUnit.SECONDS));
                if (i == 2) {
                    var owners = frame.roster().stream().filter(peer -> peer.user() == 51).toList();
                    assertEquals("Session Owner", owners.getFirst().username());
                    assertEquals(owners.getFirst().color(), owners.getLast().color());
                    assertTrue(!owners.getFirst().session().equals(owners.getLast().session()));
                    assertTrue(frame.roster().stream().anyMatch(peer -> peer.username().equals("Session Viewer")
                            && !peer.color().equals(owners.getFirst().color())));
                }
            }
            var samples = new java.util.ArrayList<Double>();
            for (int i = 0; i < 16; i++) {
                long start = System.nanoTime();
                second.send(endpoint, new ProjectPresence.Update("POINTER", null, null, null,
                        new ProjectPresence.Pointer(i * 12L, 60, null, null), null, null, null, null));
                var frame = firstFrames.poll(5, TimeUnit.SECONDS);
                assertNotNull(frame);
                samples.add((System.nanoTime() - start) / 1e6);
                assertEquals("POINTER", frame.type());
                assertEquals(null, frame.participant().notes());
                assertNotNull(secondFrames.poll(5, TimeUnit.SECONDS));
                assertNotNull(tabFrames.poll(5, TimeUnit.SECONDS));
            }
            samples.sort(Double::compareTo);
            System.out.printf(java.util.Locale.ROOT, "Loopback STOMP presence ms n=%d median=%.2f p95=%.2f max=%.2f%n",
                    samples.size(), (samples.get(7) + samples.get(8)) / 2, samples.get(15), samples.getLast());
            when(collaborators.findByProjectIdAndUserId(id, 52)).thenReturn(Optional.empty());
            first.send(endpoint, new ProjectPresence.Update("STATE", null, "tracks", null, null,
                    java.util.List.of(), java.util.List.of("clip"), "audio", null));
            assertNotNull(firstFrames.poll(5, TimeUnit.SECONDS));
            assertNotNull(tabFrames.poll(5, TimeUnit.SECONDS));
            assertEquals(null, secondFrames.poll(300, TimeUnit.MILLISECONDS));
            tab.disconnect();
            var left = firstFrames.poll(5, TimeUnit.SECONDS);
            assertNotNull(left);
            assertEquals("LEFT", left.type());
            org.mockito.Mockito.verifyNoInteractions(projects);
        } finally {
            client.stop();
        }
    }

    private LinkedBlockingQueue<ProjectPresence.Frame> presenceQueue(StompSession session, String topic) {
        var frames = new LinkedBlockingQueue<ProjectPresence.Frame>();
        session.subscribe(topic, new StompFrameHandler() {
            @Override public Type getPayloadType(StompHeaders headers) { return ProjectPresence.Frame.class; }
            @Override public void handleFrame(StompHeaders headers, Object payload) {
                frames.add((ProjectPresence.Frame) payload);
            }
        });
        return frames;
    }

    private WebSocketStompClient newClient() {
        var client = new WebSocketStompClient(new StandardWebSocketClient());
        client.setMessageConverter(new JacksonJsonMessageConverter());
        return client;
    }

    private StompSession connect(WebSocketStompClient client, String cookie, String origin,
                                 String forwarded) throws Exception {
        var headers = new WebSocketHttpHeaders();
        headers.setOrigin(origin);
        if (cookie != null) headers.add("Cookie", cookie);
        if (forwarded != null) headers.add("Forwarded", forwarded);
        return client.connectAsync("ws://127.0.0.1:" + port + "/ws", headers,
                new StompSessionHandlerAdapter() {}).get(5, TimeUnit.SECONDS);
    }

    private String localOrigin() {
        return "http://127.0.0.1:" + port;
    }

    private String sessionCookie(int user) throws Exception {
        var request = HttpRequest.newBuilder(URI.create(localOrigin() + "/test-session/" + user)).build();
        var response = HttpClient.newHttpClient().send(request, HttpResponse.BodyHandlers.discarding());
        assertEquals(200, response.statusCode());
        return response.headers().firstValue("Set-Cookie").orElseThrow().split(";", 2)[0];
    }

    private boolean hasSubscription(String destination) {
        return !broker.getSubscriptionRegistry().findSubscriptions(messageFor(destination)).isEmpty();
    }

    private boolean hasPrivateSubscription(int user) {
        var resolved = userDestinations.resolveDestination(messageFor("/user/" + user + "/queue/sync"));
        return resolved != null && resolved.getTargetDestinations().stream().anyMatch(this::hasSubscription);
    }

    private static org.springframework.messaging.Message<byte[]> messageFor(String destination) {
        var headers = SimpMessageHeaderAccessor.create(SimpMessageType.MESSAGE);
        headers.setDestination(destination);
        return MessageBuilder.createMessage(new byte[0], headers.getMessageHeaders());
    }

    private static class EventQueue implements StompFrameHandler {
        private final LinkedBlockingQueue<ProjectSyncEvent> events = new LinkedBlockingQueue<>();

        @Override
        public Type getPayloadType(StompHeaders headers) {
            return ProjectSyncEvent.class;
        }

        @Override
        public void handleFrame(StompHeaders headers, Object payload) {
            events.add((ProjectSyncEvent) payload);
        }

        ProjectSyncEvent next() throws InterruptedException {
            ProjectSyncEvent event = events.poll(5, TimeUnit.SECONDS);
            assertNotNull(event, "Expected a collaboration event");
            return event;
        }
    }
}
