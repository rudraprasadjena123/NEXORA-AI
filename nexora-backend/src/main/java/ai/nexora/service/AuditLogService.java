package ai.nexora.service;

import ai.nexora.entity.AuditLog;
import ai.nexora.repository.AuditLogRepository;
import ai.nexora.security.CorrelationIdFilter;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.slf4j.MDC;
import org.springframework.stereotype.Service;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.HexFormat;
import java.util.Map;

/**
 * Persists structured security audit logs for authentication, account lifecycle, and access denials.
 * Stores only SHA-256 hashed client IPs to minimize PII retention.
 */
@Service
public class AuditLogService {

    private static final Logger log = LoggerFactory.getLogger(AuditLogService.class);

    private final AuditLogRepository auditLogRepository;
    private final ObjectMapper objectMapper;

    public AuditLogService(AuditLogRepository auditLogRepository, ObjectMapper objectMapper) {
        this.auditLogRepository = auditLogRepository;
        this.objectMapper = objectMapper;
    }

    public void record(String userId, String action, String outcome, String remoteAddr, String detail) {
        try {
            AuditLog entry = new AuditLog();
            entry.setUserId(userId);
            entry.setRequestId(MDC.get(CorrelationIdFilter.MDC_KEY));
            entry.setAction(truncate(action, 64));
            entry.setOutcome(parseOutcome(outcome));
            entry.setIpHash(hashIp(remoteAddr));
            if (detail != null && !detail.isBlank()) {
                entry.setDetailsJson(serializeDetail(detail));
            }
            auditLogRepository.save(entry);
        } catch (Exception ex) {
            // Audit persistence must never crash the request flow or leak stack traces to callers
            log.warn("Failed to persist audit log entry action={} outcome={}", action, outcome);
        }
    }

    private AuditLog.Outcome parseOutcome(String raw) {
        if (raw == null) return AuditLog.Outcome.FAILURE;
        return switch (raw.toUpperCase()) {
            case "SUCCESS" -> AuditLog.Outcome.SUCCESS;
            case "DENIED" -> AuditLog.Outcome.DENIED;
            default -> AuditLog.Outcome.FAILURE;
        };
    }

    private String hashIp(String ip) {
        if (ip == null || ip.isBlank()) return null;
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] digest = md.digest(ip.trim().getBytes(StandardCharsets.UTF_8));
            return HexFormat.of().formatHex(digest);
        } catch (NoSuchAlgorithmException ex) {
            return null;
        }
    }

    private String serializeDetail(String detail) {
        try {
            return objectMapper.writeValueAsString(Map.of("reason", truncate(detail, 240)));
        } catch (JsonProcessingException ex) {
            return null;
        }
    }

    private String truncate(String val, int max) {
        if (val == null) return "";
        return val.length() > max ? val.substring(0, max) : val;
    }
}
