package im.mondchat.biz.common;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import org.junit.jupiter.api.Test;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

class ApiExceptionHandlerTest {

    private final MockMvc mockMvc = MockMvcBuilders.standaloneSetup(new RequiredParamController())
            .setControllerAdvice(new ApiExceptionHandler())
            .build();

    @Test
    void missingRequiredQueryParameterReturnsValidationFailedWithField() throws Exception {
        mockMvc.perform(get("/test/required"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("validation_failed"))
                .andExpect(jsonPath("$.field").value("group_no"));
    }

    @RestController
    static class RequiredParamController {

        @GetMapping("/test/required")
        public String required(@RequestParam("group_no") long groupNo) {
            return Long.toString(groupNo);
        }
    }
}
