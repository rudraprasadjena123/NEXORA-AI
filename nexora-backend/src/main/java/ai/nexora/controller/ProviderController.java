package ai.nexora.controller;

import ai.nexora.ai.router.ModelRouter;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.Map;

@RestController
@RequestMapping("/api/v1")
public class ProviderController {

    private final ModelRouter modelRouter;

    public ProviderController(ModelRouter modelRouter) {
        this.modelRouter = modelRouter;
    }

    @GetMapping("/health")
    public Map<String, Object> health(Authentication authentication) {
        String key = authentication != null ? authentication.getName() : "anonymous";
        return Map.of(
                "status", "UP",
                "usage", Map.of(
                        "used", modelRouter.getDailyUsed(key),
                        "limit", modelRouter.getDailyLimit()
                )
        );
    }

    @GetMapping("/providers")
    public Map<String, Object> listProviders(Authentication authentication) {
        String key = authentication != null ? authentication.getName() : "anonymous";
        return Map.of(
                "providers", modelRouter.getProviderHealthPayload(),
                "usage", Map.of(
                        "used", modelRouter.getDailyUsed(key),
                        "limit", modelRouter.getDailyLimit()
                )
        );
    }
}
