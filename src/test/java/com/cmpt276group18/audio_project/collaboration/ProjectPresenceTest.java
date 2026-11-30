package com.cmpt276group18.audio_project.collaboration;

import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.mockito.ArgumentMatchers.argThat;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import java.util.Collections;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicLong;

import org.junit.jupiter.api.Test;
import org.springframework.messaging.simp.SimpMessagingTemplate;

import com.cmpt276group18.audio_project.service.ProjectService;

class ProjectPresenceTest {
    @Test
    void leasesExpireAndLeaveNoParticipant() {
        var broker = mock(SimpMessagingTemplate.class);
        var projects = mock(ProjectService.class);
        var time = new AtomicLong(100000L);
        var presence = new ProjectPresence(broker, projects, time::get);
        UUID project = UUID.randomUUID();
        when(projects.presenceUsername(42)).thenReturn("Editor");
        presence.update(project, "socket", () -> "42", new ProjectPresence.Update(
                "JOIN", "probe", "piano", null, null, List.of("note"), List.of(), null, null));
        time.addAndGet(31000);
        presence.reap();
        verify(broker).convertAndSend(eq("/topic/projects/" + project + "/presence"),
                argThat((ProjectPresence.Frame frame) -> frame.type().equals("LEFT")));
    }

    @Test
    void rejectsOversizedInvalidOrPointerOnlySelections() {
        assertFalse(ProjectPresence.valid(new ProjectPresence.Update("STATE", null, "piano",
                null, null, Collections.nCopies(97, "note"), List.of(), null, null)));
        assertFalse(ProjectPresence.valid(new ProjectPresence.Update("POINTER", null, null, null,
                new ProjectPresence.Pointer(0, 128, null, null), null, null, null, null)));
        assertFalse(ProjectPresence.valid(new ProjectPresence.Update("POINTER", null, null, null,
                null, List.of("note"), null, null, null)));
    }
}
