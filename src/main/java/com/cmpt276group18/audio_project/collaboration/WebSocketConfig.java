package com.cmpt276group18.audio_project.collaboration;

import java.security.Principal;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;
import java.util.UUID;

import org.springframework.beans.factory.ObjectProvider;

import org.springframework.context.annotation.Configuration;
import org.springframework.scheduling.annotation.EnableScheduling;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.scheduling.concurrent.ThreadPoolTaskScheduler;
import org.springframework.transaction.event.TransactionalEventListener;
import org.springframework.dao.DataAccessException;
import org.springframework.http.HttpStatus;
import org.springframework.http.server.ServerHttpRequest;
import org.springframework.http.server.ServerHttpResponse;
import org.springframework.messaging.Message;
import org.springframework.messaging.MessageChannel;
import org.springframework.messaging.simp.SimpMessageHeaderAccessor;
import org.springframework.messaging.simp.config.ChannelRegistration;
import org.springframework.messaging.simp.user.SimpUserRegistry;
import org.springframework.messaging.support.ChannelInterceptor;
import org.springframework.messaging.simp.config.MessageBrokerRegistry;
import org.springframework.web.socket.WebSocketHandler;
import org.springframework.web.socket.config.annotation.EnableWebSocketMessageBroker;
import org.springframework.web.socket.config.annotation.StompEndpointRegistry;
import org.springframework.web.socket.config.annotation.WebSocketMessageBrokerConfigurer;
import org.springframework.web.socket.config.annotation.WebSocketTransportRegistration;
import org.springframework.web.socket.server.support.DefaultHandshakeHandler;
import org.springframework.web.socket.server.support.HttpSessionHandshakeInterceptor;

import com.cmpt276group18.audio_project.controller.UserManagementController;
import com.cmpt276group18.audio_project.service.ProjectService;
import com.cmpt276group18.audio_project.service.ProjectService.ProjectAccessException;

import org.springframework.context.annotation.Bean;
import org.springframework.web.socket.server.standard.ServletServerContainerFactoryBean;

@Configuration
@EnableWebSocketMessageBroker
@EnableScheduling
public class WebSocketConfig implements WebSocketMessageBrokerConfigurer {
    private final ProjectChannelInterceptor projectChannelInterceptor;

    private final ObjectProvider<SimpUserRegistry> users;
    private final ProjectService projects;
    private final Map<PresenceRecipient, PointerGrant> pointerAccess = new ConcurrentHashMap<>();
    private final AtomicLong permissionsGeneration = new AtomicLong();
    private record PresenceRecipient(UUID projectId, int userId) {}
    private record PointerGrant(long expires, long generation) {}

    @TransactionalEventListener
    public void revokePointerAccess(ProjectService.ProjectAccessRemoved event) {
        permissionsGeneration.incrementAndGet();
        pointerAccess.keySet().removeIf(recipient -> recipient.projectId().equals(event.projectId()));
    }

    @Scheduled(fixedDelay = 5000)
    public void expirePointerAccess() {
        long now = System.nanoTime();
        pointerAccess.values().removeIf(grant -> now - grant.expires() >= 0);
    }

    @Bean(name = "taskScheduler")
    public ThreadPoolTaskScheduler projectBrokerHeartbeats() {
        var scheduler = new ThreadPoolTaskScheduler();
        scheduler.setThreadNamePrefix("project-scheduler-");
        scheduler.setPoolSize(2);
        return scheduler;
    }

    public WebSocketConfig(ProjectChannelInterceptor projectChannelInterceptor,
                           ObjectProvider<SimpUserRegistry> users, ProjectService projects) {
        this.projectChannelInterceptor = projectChannelInterceptor;
        this.users = users;
        this.projects = projects;
    }

    @Override
    public void configureMessageBroker(MessageBrokerRegistry config) {
        config.setPreservePublishOrder(true);
        config.enableSimpleBroker("/topic", "/queue")
                .setTaskScheduler(projectBrokerHeartbeats())
                .setHeartbeatValue(new long[] {10000, 10000});
        config.setApplicationDestinationPrefixes("/app");
        config.setUserDestinationPrefix("/user");
    }

    @Override
    public void registerStompEndpoints(StompEndpointRegistry registry) {
        // Spring defaults to same-origin requests. Forwarded headers preserve the
        // public HTTPS origin when Render terminates TLS before the servlet.
        registry.setPreserveReceiveOrder(true);
        registry.addEndpoint("/ws")
                .addInterceptors(new HttpSessionHandshakeInterceptor() {
                    @Override
                    public boolean beforeHandshake(ServerHttpRequest request,
                                                   ServerHttpResponse response,
                                                   WebSocketHandler wsHandler,
                                                   Map<String, Object> attributes) throws Exception {
                        boolean allowed = super.beforeHandshake(request, response, wsHandler, attributes);
                        if (!allowed || attributes.get(UserManagementController.SESSION_USER_ID) == null) {
                            response.setStatusCode(HttpStatus.UNAUTHORIZED);
                            return false;
                        }
                        return true;
                    }
                })
                .setHandshakeHandler(new DefaultHandshakeHandler() {
                    @Override
                    protected Principal determineUser(ServerHttpRequest request,
                                                      WebSocketHandler wsHandler,
                                                      Map<String, Object> attributes) {
                        Object userId = attributes.get(UserManagementController.SESSION_USER_ID);
                        return userId != null ? userId::toString : null;
                    }
                });
    }

    @Override
    public void configureClientInboundChannel(ChannelRegistration registration) {
        registration.interceptors(projectChannelInterceptor);
    }

    @Override
    public void configureClientOutboundChannel(ChannelRegistration registration) {
        registration.interceptors(new ChannelInterceptor() {
            @Override
            public Message<?> preSend(Message<?> message, MessageChannel channel) {
                String destination = SimpMessageHeaderAccessor.getDestination(message.getHeaders());
                if (destination == null || !destination.startsWith("/topic/projects/")) return message;
                String sessionId = SimpMessageHeaderAccessor.getSessionId(message.getHeaders());
                // Recheck the actual recipient even if its subscription predates revocation.
                try {
                    String project = destination.substring("/topic/projects/".length());
                    int slash = project.indexOf('/');
                    UUID projectId = UUID.fromString(slash < 0 ? project : project.substring(0, slash));
                    var user = users.getObject().getUsers().stream()
                            .filter(candidate -> candidate.getSession(sessionId) != null)
                            .findFirst().orElse(null);
                    if (user == null) return null;
                    int userId = Integer.parseInt(user.getName());
                    if (destination.endsWith("/presence") &&
                            Boolean.TRUE.equals(message.getHeaders().get(ProjectPresence.POINTER_HEADER))) {
                        var recipient = new PresenceRecipient(projectId, userId);
                        long now = System.nanoTime();
                        long generation = permissionsGeneration.get();
                        PointerGrant grant = pointerAccess.get(recipient);
                        if (grant != null && grant.generation() == generation && now - grant.expires() < 0) {
                            return message;
                        }
                        projects.roleForUser(projectId, userId);
                        // Only cursor coordinates may use a short, non-sliding positive grant.
                        if (pointerAccess.size() < 4096 && generation == permissionsGeneration.get()) {
                            pointerAccess.put(recipient, new PointerGrant(now + TimeUnit.MILLISECONDS.toNanos(250), generation));
                        }
                    } else {
                        projects.roleForUser(projectId, userId);
                    }
                    return message;
                } catch (IllegalArgumentException | ProjectAccessException | DataAccessException denied) {
                    return null;
                }
            }
        });
    }

    @Override
    public void configureWebSocketTransport(WebSocketTransportRegistration registry) {
        registry.setMessageSizeLimit(2 * 1024 * 1024);      // 2 MB max incoming STOMP frame
        registry.setSendBufferSizeLimit(4 * 1024 * 1024);   // 4 MB outbound buffer
        registry.setSendTimeLimit(20 * 1000);               // 20s send timeout
    }

    @Bean
    public ServletServerContainerFactoryBean createWebSocketContainer() {
        ServletServerContainerFactoryBean container = new ServletServerContainerFactoryBean();
        container.setMaxTextMessageBufferSize(2 * 1024 * 1024);
        container.setMaxBinaryMessageBufferSize(2 * 1024 * 1024);
        return container;
    }
}
