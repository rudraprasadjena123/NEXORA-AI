package ai.nexora.controller;

import ai.nexora.ai.router.ModelRouter;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;
import java.util.Map;

@RestController
@RequestMapping("/api/v1/usage")
public class UsageController {

    private final ModelRouter modelRouter;

    public UsageController(ModelRouter modelRouter) {
        this.modelRouter = modelRouter;
    }

    @GetMapping("/summary")
    public Map<String, Object> summary(Authentication auth) {
        String userKey = auth != null ? auth.getName() : "anonymous";
        int used = modelRouter.getDailyUsed(userKey);
        return Map.of(
                "dailyUsed", used,
                "dailyLimit", modelRouter.getDailyLimit(),
                "totalCalls", used,
                "totalSuccess", used,
                "totalFailed", 0,
                "totalOutputTokens", 0,
                "byProvider", List.of(),
                "recentLogs", List.of()
        );
    }
}
