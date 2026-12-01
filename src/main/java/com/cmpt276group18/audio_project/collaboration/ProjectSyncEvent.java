package com.cmpt276group18.audio_project.collaboration;

import java.util.UUID;

public record ProjectSyncEvent(
        UUID projectId,
        Integer actorUserId,
        String actorUsername,
        String clientId,
        String type,
        String targetId,
        Long revision,
        String name,
        Object payload,
        String snapshot,
        String error,
        long timestamp, Timing timing
) {
    public record Timing(String id, Double estimatedServerStart, long received, double databaseMs, double serverMs) {}

    public ProjectSyncEvent(UUID projectId, Integer actorUserId, String actorUsername, String clientId,
                            String type, String targetId, Long revision, String name, Object payload,
                            String snapshot, String error, long timestamp) {
        this(projectId, actorUserId, actorUsername, clientId, type, targetId, revision, name, payload, snapshot,
                error, timestamp, null);
    }
}