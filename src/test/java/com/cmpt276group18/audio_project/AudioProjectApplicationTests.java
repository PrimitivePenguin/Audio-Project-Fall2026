package com.cmpt276group18.audio_project;

import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

import com.cmpt276group18.audio_project.controller.ProjectController;
import com.cmpt276group18.audio_project.controller.UserManagementController;
import com.cmpt276group18.audio_project.models.usermanagement.UserInfo;
import com.cmpt276group18.audio_project.models.usermanagement.UserRepository;
import com.cmpt276group18.audio_project.service.ProjectService;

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
