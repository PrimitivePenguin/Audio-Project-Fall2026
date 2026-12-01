package com.cmpt276group18.audio_project;

import java.lang.reflect.Type;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.Locale;
import java.util.UUID;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;

import org.junit.jupiter.api.Test;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.messaging.converter.JacksonJsonMessageConverter;
import org.springframework.messaging.simp.SimpMessageHeaderAccessor;
import org.springframework.messaging.simp.SimpMessageType;
import org.springframework.messaging.simp.broker.SimpleBrokerMessageHandler;
import org.springframework.messaging.simp.stomp.StompFrameHandler;
import org.springframework.messaging.simp.stomp.StompHeaders;
import org.springframework.messaging.simp.stomp.StompSession;
import org.springframework.messaging.simp.stomp.StompSessionHandlerAdapter;
import org.springframework.messaging.simp.user.UserDestinationResolver;
import org.springframework.messaging.support.MessageBuilder;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
import org.springframework.web.socket.WebSocketHttpHeaders;
import org.springframework.web.socket.client.standard.StandardWebSocketClient;
import org.springframework.web.socket.messaging.WebSocketStompClient;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

import com.cmpt276group18.audio_project.collaboration.ProjectSyncEvent;
import com.cmpt276group18.audio_project.collaboration.ProjectSyncRequest;
import com.cmpt276group18.audio_project.controller.ProjectController;
import com.cmpt276group18.audio_project.models.projects.ProjectRole;
import com.cmpt276group18.audio_project.controller.UserManagementController;
import com.cmpt276group18.audio_project.models.usermanagement.UserInfo;
import com.cmpt276group18.audio_project.models.usermanagement.UserRepository;
import com.cmpt276group18.audio_project.service.ProjectService;

import static org.awaitility.Awaitility.await;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;
import org.springframework.boot.test.context.SpringBootTest;

@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT,
        properties = "server.address=127.0.0.1")
class AudioProjectApplicationTests {

	@Test
	void contextLoads() {
	}


    @Autowired ProjectController projectController;
    @Autowired ProjectService projects;
    @Autowired UserRepository users;
    @Autowired SimpleBrokerMessageHandler broker;
    @Autowired UserDestinationResolver userDestinations;
    @LocalServerPort int port;

    @Test
    void independentLoginsRejectConcurrentSnapshotsAndRecoverTheCommittedRevision() throws Exception {
        var passwords = new BCryptPasswordEncoder();
        int ownerId = users.save(new UserInfo("race-owner", passwords.encode("test-pass"), "race-owner@example.test")).getId();
        int editorId = users.save(new UserInfo("race-editor", passwords.encode("test-pass"), "race-editor@example.test")).getId();
        var project = projects.create(ownerId, "Race", "{\"notes\":[{\"id\":\"shared\",\"midi\":60}]}");
        UUID id = project.getId();
        projects.addCollaborator(id, ownerId, "race-editor", ProjectRole.EDITOR);

        var http = HttpClient.newHttpClient();
        String ownerCookie = login(http, "race-owner");
        String editorCookie = login(http, "race-editor");
        String topic = "/topic/projects/" + id;
        String endpoint = "/app/projects/" + id + "/sync";
        var stomp = new WebSocketStompClient(new StandardWebSocketClient());
        stomp.setMessageConverter(new JacksonJsonMessageConverter());
        try {
            var owner = connect(stomp, ownerCookie);
            var editor = connect(stomp, editorCookie);
            var ownerReplies = subscribe(owner, "/user/queue/sync");
            var editorReplies = subscribe(editor, "/user/queue/sync");
            var ownerUpdates = subscribe(owner, topic);
            var editorUpdates = subscribe(editor, topic);
            await().atMost(Duration.ofSeconds(5)).until(() ->
                    subscriptionCount(topic) == 2 && privateSubscribed(ownerId) && privateSubscribed(editorId));

            long base = project.getVersion();
            // Both users edit the same stable note from the same revision.
            owner.send(endpoint, mutation("owner", base, "{\"notes\":[{\"id\":\"shared\",\"midi\":62}]}"));
            editor.send(endpoint, mutation("editor", base, "{\"notes\":[]}"));
            var first = next(ownerReplies);
            var second = next(editorReplies);
            var ack = "ACK".equals(first.type()) ? first : second;
            var conflict = ack == first ? second : first;
            assertEquals("ACK", ack.type());
            assertEquals("CONFLICT", conflict.type());
            assertEquals(base + 1, ack.revision());
            assertEquals(ack.revision(), conflict.revision());
            System.out.printf(Locale.ROOT, "Authenticated JPA mutation transaction ms %.2f%n", ack.timing().databaseMs());
            var winner = projects.findReadable(id, editorId).orElseThrow();
            assertEquals(winner.getProjectData(), next(ownerUpdates).snapshot());
            assertEquals(winner.getProjectData(), next(editorUpdates).snapshot());

            // Reconnect with the same independently authenticated HTTP session and request state.
            editor.disconnect();
            editor = connect(stomp, editorCookie);
            editorReplies = subscribe(editor, "/user/queue/sync");
            editorUpdates = subscribe(editor, topic);
            await().atMost(Duration.ofSeconds(5)).until(() -> subscriptionCount(topic) == 2 && privateSubscribed(editorId));
            editor.send(endpoint, new ProjectSyncRequest("editor-reopened", "REQUEST_STATE",
                    "state-1", null, null, null, null));
            var recovered = next(editorReplies);
            assertEquals(ack.revision(), recovered.revision());
            assertEquals(winner.getProjectData(), recovered.snapshot());

            String body = "{\"name\":\"REST save\",\"version\":" + recovered.revision() + "}";
            URI uri = URI.create("http://127.0.0.1:" + port + "/api/projects/" + id);
            var save = HttpRequest.newBuilder(uri).header("Cookie", editorCookie)
                    .header("Content-Type", "application/json")
                    .PUT(HttpRequest.BodyPublishers.ofString(body)).build();
            assertEquals(200, http.send(save, HttpResponse.BodyHandlers.discarding()).statusCode());
            var restUpdate = next(ownerUpdates);
            assertEquals("REST_SYNC", restUpdate.type());
            assertEquals(recovered.revision() + 1, restUpdate.revision());
            assertEquals(restUpdate.revision(), next(editorUpdates).revision());
            assertEquals(409, http.send(save, HttpResponse.BodyHandlers.discarding()).statusCode());

            var refresh = HttpRequest.newBuilder(uri).header("Cookie", ownerCookie).GET().build();
            var response = http.send(refresh, HttpResponse.BodyHandlers.ofString());
            assertEquals(200, response.statusCode());
            assertTrue(response.body().contains("REST save"));
            assertEquals(restUpdate.revision(), projects.findReadable(id, ownerId).orElseThrow().getVersion());
            owner.disconnect();
            editor.disconnect();
        } finally {
            stomp.stop();
        }
    }

    private String login(HttpClient http, String username) throws Exception {
        var request = HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + port + "/login"))
                .header("Content-Type", "application/x-www-form-urlencoded")
                .POST(HttpRequest.BodyPublishers.ofString("username=" + username + "&password=test-pass")).build();
        var response = http.send(request, HttpResponse.BodyHandlers.discarding());
        assertEquals(302, response.statusCode());
        return response.headers().firstValue("Set-Cookie").orElseThrow().split(";", 2)[0];
    }

    private StompSession connect(WebSocketStompClient client, String cookie) throws Exception {
        var headers = new WebSocketHttpHeaders();
        headers.setOrigin("http://127.0.0.1:" + port);
        headers.add("Cookie", cookie);
        return client.connectAsync("ws://127.0.0.1:" + port + "/ws", headers,
                new StompSessionHandlerAdapter() {}).get(5, TimeUnit.SECONDS);
    }

    private static LinkedBlockingQueue<ProjectSyncEvent> subscribe(StompSession session, String destination) {
        var queue = new LinkedBlockingQueue<ProjectSyncEvent>();
        session.subscribe(destination, new StompFrameHandler() {
            @Override public Type getPayloadType(StompHeaders headers) { return ProjectSyncEvent.class; }
            @Override public void handleFrame(StompHeaders headers, Object payload) {
                queue.add((ProjectSyncEvent) payload);
            }
        });
        return queue;
    }

    private static ProjectSyncEvent next(LinkedBlockingQueue<ProjectSyncEvent> queue) throws InterruptedException {
        var event = queue.poll(5, TimeUnit.SECONDS);
        assertNotNull(event);
        return event;
    }

    private static ProjectSyncRequest mutation(String client, long base, String snapshot) {
        return new ProjectSyncRequest(client, "NOTES_SYNC", "shared", base, "Race", null, snapshot,
                new ProjectSyncRequest.Trace(UUID.randomUUID().toString(), null));
    }

    private static org.springframework.messaging.Message<byte[]> destination(String topic) {
        var headers = SimpMessageHeaderAccessor.create(SimpMessageType.MESSAGE);
        headers.setDestination(topic);
        return MessageBuilder.createMessage(new byte[0], headers.getMessageHeaders());
    }

    private int subscriptionCount(String topic) {
        return broker.getSubscriptionRegistry().findSubscriptions(destination(topic)).size();
    }

    private boolean privateSubscribed(int userId) {
        var target = userDestinations.resolveDestination(destination("/user/" + userId + "/queue/sync"));
        return target != null && target.getTargetDestinations().stream().anyMatch(topic -> subscriptionCount(topic) > 0);
    }


    @Test
    void dashboardActionsUsePersistedRolesAndPreserveProjectDataOnRename() throws Exception {
        int owner = users.save(new UserInfo("fixture-owner", "unused", "owner@example.test")).getId();
        int editor = users.save(new UserInfo("fixture-editor", "unused", "editor@example.test")).getId();
        int viewer = users.save(new UserInfo("fixture-viewer", "unused", "viewer@example.test")).getId();
        String session = UserManagementController.SESSION_USER_ID;
        var project = projects.create(owner, "Original", "{\"notes\":[1]}");
        String url = "/api/projects/" + project.getId();
        String collaborators = url + "/collaborators";
        String editorUrl = collaborators + "/" + editor;
        String media = "application/json";
        var mvc = MockMvcBuilders.standaloneSetup(projectController).build();

        mvc.perform(post(collaborators).sessionAttr(session, owner).contentType(media)
                .content("{\"usernameOrEmail\":\"absent\",\"role\":\"EDITOR\"}"))
                .andExpect(status().isNotFound());
        mvc.perform(post(collaborators).sessionAttr(session, owner).contentType(media)
                .content("{\"usernameOrEmail\":\"fixture-editor\",\"role\":\"EDITOR\"}"))
                .andExpect(status().isCreated());
        mvc.perform(post(collaborators).sessionAttr(session, owner).contentType(media)
                .content("{\"usernameOrEmail\":\"viewer@example.test\",\"role\":\"VIEWER\"}"))
                .andExpect(status().isCreated());
        for (int user : new int[] {editor, viewer}) {
            mvc.perform(get(collaborators).sessionAttr(session, user)).andExpect(status().isOk());
            mvc.perform(delete(url).sessionAttr(session, user)).andExpect(status().isForbidden());
            mvc.perform(delete(editorUrl).sessionAttr(session, user)).andExpect(status().isForbidden());
            mvc.perform(patch(editorUrl).sessionAttr(session, user).contentType(media)
                    .content("{\"role\":\"VIEWER\"}")).andExpect(status().isForbidden());
            mvc.perform(post(collaborators).sessionAttr(session, user).contentType(media)
                    .content("{\"usernameOrEmail\":\"absent\",\"role\":\"EDITOR\"}"))
                    .andExpect(status().isForbidden());
        }

        String rename = "{\"name\":\" Renamed \",\"version\":" + project.getVersion() + "}";
        mvc.perform(put(url).sessionAttr(session, viewer).contentType(media).content(rename))
                .andExpect(status().isForbidden());
        mvc.perform(put(url).sessionAttr(session, editor).contentType(media).content(rename))
                .andExpect(status().isOk()).andExpect(jsonPath("$.name").value("Renamed"))
                .andExpect(jsonPath("$.projectData").value("{\"notes\":[1]}"));
        mvc.perform(put(url).sessionAttr(session, owner).contentType(media).content(rename))
                .andExpect(status().isConflict());
        mvc.perform(patch(editorUrl).sessionAttr(session, owner).contentType(media)
                .content("{\"role\":\"VIEWER\"}")).andExpect(status().isOk());
        mvc.perform(put(url).sessionAttr(session, editor).contentType(media).content(rename))
                .andExpect(status().isForbidden());
        mvc.perform(delete(editorUrl).sessionAttr(session, owner)).andExpect(status().isNoContent());
        mvc.perform(get(collaborators).sessionAttr(session, editor)).andExpect(status().isForbidden());
        mvc.perform(post(url + "/leave").sessionAttr(session, viewer)).andExpect(status().isNoContent());
        mvc.perform(post(url + "/leave").sessionAttr(session, owner)).andExpect(status().isForbidden());
        mvc.perform(delete(url).sessionAttr(session, owner)).andExpect(status().isNoContent());
    }
}
