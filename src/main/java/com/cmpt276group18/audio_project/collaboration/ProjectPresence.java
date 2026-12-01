package com.cmpt276group18.audio_project.collaboration;

import java.security.Principal;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.function.LongSupplier;

import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.event.EventListener;
import org.springframework.messaging.handler.annotation.DestinationVariable;
import org.springframework.messaging.handler.annotation.Header;
import org.springframework.messaging.handler.annotation.MessageMapping;
import org.springframework.messaging.simp.SimpMessagingTemplate;
import org.springframework.messaging.simp.SimpMessageHeaderAccessor;
import org.springframework.messaging.simp.SimpMessageType;
import org.springframework.stereotype.Controller;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.web.socket.messaging.SessionDisconnectEvent;

import com.cmpt276group18.audio_project.service.ProjectService;

@Controller
public class ProjectPresence {
    static final String POINTER_HEADER = "jukeboxPointerFrame";
    static final int MAX_IDS = 96;
    private static final int MAX_SESSIONS = 24;
    private static final long EXPIRY_MS = 30000;
    private static final List<String> COLORS = List.of(
            "#ff6d89", "#57f4cc", "#ffe35e", "#86aaff", "#f39cff", "#ffab5e",
            "#67dcff", "#c9f763", "#ff8770", "#c1a7ff", "#60ea8b", "#ffadd6",
            "#82caff", "#ffe8ad", "#d5d0ff", "#ffc8ab", "#a8e865", "#f6aaff",
            "#f6c7ff", "#aaf9ee", "#fb8de1", "#a7b0ff", "#e9f481", "#f5ca70");
    private static final Set<String> TYPES = Set.of("JOIN", "STATE", "POINTER", "LEAVE");
    private final Map<String, Session> sessions = new HashMap<>();
    private final Map<UUID, Map<Integer, ColorLease>> colorLeases = new HashMap<>();

    private record ColorLease(String color, long lastSeen) {}
    private final SimpMessagingTemplate broker;
    private final ProjectService projects;
    private final LongSupplier clock;

    @Autowired
    public ProjectPresence(SimpMessagingTemplate broker, ProjectService projects) {
        this(broker, projects, System::currentTimeMillis);
    }

    ProjectPresence(SimpMessagingTemplate broker, ProjectService projects, LongSupplier clock) {
        this.broker = broker;
        this.projects = projects;
        this.clock = clock;
    }

    public record Pointer(long tick, Integer pitch, String lane, Double fraction) {}
    public record Update(String type, String nonce, String workspace, String track,
                         Pointer pointer, List<String> notes, List<String> clips, String lane, Double estimatedServerStart) {}
    public record Participant(UUID session, int user, String username, String color,
                              String workspace, String track, Pointer pointer,
                              List<String> notes, List<String> clips, String lane, long sequence) {}
    public record Frame(String type, Participant participant, List<Participant> roster,
                        UUID session, String nonce, long received, long sent, Double estimatedServerStart) {}

    private static final class Session {
        final UUID project;
        Participant participant;
        long lastSeen;

        Session(UUID project, Participant participant, long lastSeen) {
            this.project = project;
            this.participant = participant;
            this.lastSeen = lastSeen;
        }
    }

    @MessageMapping("/projects/{project}/presence")
    public synchronized void update(@DestinationVariable UUID project, @Header("simpSessionId") String sessionId,
                                    Principal principal, Update update) {
        long now = clock.getAsLong();
        if (principal == null || !valid(update)) return;
        int user = Integer.parseInt(principal.getName()); // Identity comes from the authenticated handshake.
        expire(now);
        Session session = sessions.get(sessionId);
        if (session != null && (!session.project.equals(project) || session.participant.user() != user)) {
            remove(sessionId);
            session = null;
        }
        if ("LEAVE".equals(update.type())) {
            remove(sessionId);
            return;
        }

        if (session == null) {
            if (!"JOIN".equals(update.type()) || members(project).size() >= MAX_SESSIONS) return;
            Participant participant = new Participant(UUID.randomUUID(), user, projects.presenceUsername(user),
                    color(project, user, now), "piano", null, null, List.of(), List.of(), null, 0);
            session = new Session(project, participant, now);
            sessions.put(sessionId, session);
        }
        session.lastSeen = now;
        Participant previous = session.participant;
        boolean pointerOnly = "POINTER".equals(update.type());
        Participant next = new Participant(previous.session(), user, previous.username(), previous.color(),
                pointerOnly ? previous.workspace() : update.workspace(),
                pointerOnly ? previous.track() : update.track(), update.pointer(),
                pointerOnly ? previous.notes() : List.copyOf(update.notes()),
                pointerOnly ? previous.clips() : List.copyOf(update.clips()),
                pointerOnly ? previous.lane() : update.lane(), previous.sequence() + 1);
        session.participant = next;
        Double started = update.estimatedServerStart();
        if (started != null && (!Double.isFinite(started) || Math.abs(now - started) > 30000)) started = null;
        if ("JOIN".equals(update.type())) {
            publish(project, new Frame("ROSTER", null, members(project), next.session(), update.nonce(), now, clock.getAsLong(), started));
        } else if (pointerOnly) {
            // Sparse updates keep selection IDs out of the pointer hot path.
            var cursor = new Participant(next.session(), user, null, null, next.workspace(), next.track(),
                    next.pointer(), null, null, null, next.sequence());
            publish(project, new Frame("POINTER", cursor, null, next.session(), update.nonce(), now, clock.getAsLong(), started));
        } else {
            publish(project, new Frame("STATE", next, null, next.session(), update.nonce(), now, clock.getAsLong(), started));
        }
    }

    private List<Participant> members(UUID project) {
        return sessions.values().stream().filter(entry -> entry.project.equals(project)).map(entry -> entry.participant).toList();
    }

    private String color(UUID project, int user, long now) {
        var members = members(project);
        for (var member : members) if (member.user() == user) return member.color();
        var used = members.stream().map(Participant::color).toList();
        var leases = colorLeases.computeIfAbsent(project, id -> new HashMap<>());
        ColorLease own = leases.get(user);
        if (own != null && !used.contains(own.color())) return own.color();
        var reserved = leases.values().stream().map(ColorLease::color).toList();
        int start = Math.floorMod(project.hashCode() ^ Integer.rotateLeft(user * 0x9e3779b9, 11), COLORS.size());
        String best = null;
        int bestDistance = -1;
        for (int i = 0; i < COLORS.size(); i++) {
            String candidate = COLORS.get((start + i) % COLORS.size());
            if (used.contains(candidate) || reserved.contains(candidate)) continue;
            int distance = used.stream().mapToInt(color -> distanceSquared(candidate, color)).min().orElse(0);
            if (distance > bestDistance) {
                best = candidate;
                bestDistance = distance;
            }
        }
        if (best == null) {
            best = COLORS.stream().filter(candidate -> !used.contains(candidate)).findFirst().orElseThrow();
            String reclaimed = best;
            leases.values().removeIf(lease -> lease.color().equals(reclaimed));
        }
        leases.put(user, new ColorLease(best, now));
        return best;
    }

    private static int distanceSquared(String first, String second) {
        int a = Integer.parseInt(first.substring(1), 16);
        int b = Integer.parseInt(second.substring(1), 16);
        int r = (a >> 16) - (b >> 16);
        int g = ((a >> 8) & 255) - ((b >> 8) & 255);
        int blue = (a & 255) - (b & 255);
        return r * r + 2 * g * g + blue * blue;
    }

    @Scheduled(fixedDelay = 5000)
    public synchronized void reap() {
        long now = clock.getAsLong();
        expire(now);
        colorLeases.values().forEach(leases -> leases.values().removeIf(lease -> now - lease.lastSeen() > 120000));
        colorLeases.values().removeIf(Map::isEmpty);
    }

    private void expire(long now) {
        var expired = new ArrayList<String>();
        sessions.forEach((id, session) -> {
            if (now - session.lastSeen >= EXPIRY_MS) expired.add(id);
        });
        expired.forEach(this::remove);
    }

    @EventListener
    public synchronized void disconnect(SessionDisconnectEvent event) {
        remove(event.getSessionId());
    }

    private void remove(String id) {
        Session old = sessions.remove(id);
        if (old != null) {
            long now = clock.getAsLong();
            colorLeases.computeIfAbsent(old.project, project -> new HashMap<>())
                    .put(old.participant.user(), new ColorLease(old.participant.color(), now));
            publish(old.project, new Frame("LEFT", null, null, old.participant.session(), null, now, now, null));
        }
    }

    private void publish(UUID project, Frame frame) {
        String destination = "/topic/projects/" + project + "/presence";
        if ("POINTER".equals(frame.type())) {
            var headers = SimpMessageHeaderAccessor.create(SimpMessageType.MESSAGE);
            headers.setHeader(POINTER_HEADER, true);
            headers.setLeaveMutable(true);
            broker.convertAndSend(destination, frame, headers.getMessageHeaders());
        } else {
            broker.convertAndSend(destination, frame);
        }
    }

    static boolean valid(Update update) {
        if (update == null || update.type() == null || !TYPES.contains(update.type()) ||
                !identifier(update.nonce()) || !identifier(update.track()) || !identifier(update.lane())) return false;
        Pointer pointer = update.pointer();
        if (pointer != null && (pointer.tick() < 0 || pointer.tick() > 1_000_000_000 ||
                !identifier(pointer.lane()) || (pointer.pitch() != null && (pointer.pitch() < 0 || pointer.pitch() > 127)) ||
                (pointer.fraction() != null && (!Double.isFinite(pointer.fraction()) || pointer.fraction() < 0 || pointer.fraction() > 1)))) return false;
        if ("LEAVE".equals(update.type()) || "POINTER".equals(update.type())) return update.notes() == null && update.clips() == null;
        return ("piano".equals(update.workspace()) || "tracks".equals(update.workspace())) &&
                selection(update.notes()) && selection(update.clips());
    }

    private static boolean selection(List<String> ids) {
        return ids != null && ids.size() <= MAX_IDS && ids.stream().allMatch(id -> id != null && identifier(id));
    }

    private static boolean identifier(String id) {
        return id == null || (!id.isEmpty() && id.length() <= 96 && id.chars().noneMatch(Character::isISOControl));
    }
}
