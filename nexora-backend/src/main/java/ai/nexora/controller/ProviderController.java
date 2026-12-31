package ai.nexora.controller;

import ai.nexora.ai.router.ModelRouter;
import ai.nexora.security.AuthenticatedUser;
import ai.nexora.service.QuotaService;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;
import java.util.Map;

@RestController
@RequestMapping("/api/v1")
public class ProviderController {

    private final ModelRouter modelRouter;
    private final QuotaService quotaService;

    public ProviderController(ModelRouter modelRouter, QuotaService quotaService) {
        this.modelRouter = modelRouter;
        this.quotaService = quotaService;
    }

    @GetMapping("/health")
    public Map<String, Object> health(@AuthenticationPrincipal AuthenticatedUser principal) {
        List<Map<String, Object>> providers = modelRouter.getProviderHealthPayload();
        long healthyCount = providers.stream()
                .filter(p -> "HEALTHY".equals(p.get("status")))
                .count();
        long configuredCount = providers.stream()
                .filter(p -> Boolean.TRUE.equals(p.get("configured")))
                .count();

        String userId = principal == null ? null : principal.userId();
        return Map.of(
                "status", "UP",
                "healthyProviders", healthyCount,
                "configuredProviders", configuredCount,
                "usage", Map.of(
                        "used", quotaService.getDailyUsed(userId),
                        "limit", quotaService.resolveDailyLimit(userId)
                )
        );
    }

    @GetMapping("/providers")
    public Map<String, Object> listProviders(@AuthenticationPrincipal AuthenticatedUser principal) {
        String userId = principal == null ? null : principal.userId();
        return Map.of(
                "providers", modelRouter.getProviderHealthPayload(),
                "maxAgents", modelRouter.getMaxAgents(),
                "usage", Map.of(
                        "used", quotaService.getDailyUsed(userId),
                        "limit", quotaService.resolveDailyLimit(userId)
                )
        );
    }
}
