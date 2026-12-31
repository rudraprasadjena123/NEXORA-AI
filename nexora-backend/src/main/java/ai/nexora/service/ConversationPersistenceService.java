package ai.nexora.service;

import ai.nexora.ai.judge.AiJudgeEngine;
import ai.nexora.ai.provider.AIProvider;
import ai.nexora.dto.ApiDtos.ConversationDetailResponse;
import ai.nexora.dto.ApiDtos.ConversationResponse;
import ai.nexora.dto.ApiDtos.DisagreementDto;
import ai.nexora.dto.ApiDtos.EvaluationDto;
import ai.nexora.dto.ApiDtos.MessageDetailDto;
import ai.nexora.dto.ApiDtos.ModelResponseDto;
import ai.nexora.entity.AiModelEntity;
import ai.nexora.entity.AiProvider;
import ai.nexora.entity.Conversation;
import ai.nexora.entity.Disagreement;
import ai.nexora.entity.Message;
import ai.nexora.entity.ModelResponse;
import ai.nexora.entity.ResponseEvaluation;
import ai.nexora.entity.User;
import ai.nexora.exception.GlobalExceptionHandler.ApiException;
import ai.nexora.repository.AiModelRepository;
import ai.nexora.repository.AiProviderRepository;
import ai.nexora.repository.ConversationRepository;
import ai.nexora.repository.DisagreementRepository;
import ai.nexora.repository.MessageRepository;
import ai.nexora.repository.ModelResponseRepository;
import ai.nexora.repository.ResponseEvaluationRepository;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.*;
import java.util.stream.Collectors;

/**
 * Transactional persistence service for Conversations, Messages, ModelResponses,
 * ResponseEvaluations, and Disagreements across Arena, Judge, Debate, and Document Q&A flows.
 *
 * Guarantees:
 * - Strict authenticated user ownership on every read and write (cross-user IDs return 404).
 * - Scoped SHA-256 idempotency keys (`userId:clientKey`) prevent duplicates on retries without
 *   allowing cross-user collisions on the global UNIQUE index.
 * - Uses existing V1–V6 schema exclusively (no extra migrations required).
 */
@Service
public class ConversationPersistenceService {

    private static final Logger log = LoggerFactory.getLogger(ConversationPersistenceService.class);
    private static final TypeReference<List<String>> STRING_LIST_TYPE = new TypeReference<>() {};
    private static final TypeReference<List<AiJudgeEngine.RubricEntry>> RUBRIC_LIST_TYPE = new TypeReference<>() {};

    public record PersistedTurn(String conversationId, String messageId, boolean reused) {}

    private final ConversationRepository conversationRepository;
    private final MessageRepository messageRepository;
    private final ModelResponseRepository modelResponseRepository;
    private final ResponseEvaluationRepository evaluationRepository;
    private final DisagreementRepository disagreementRepository;
    private final AiModelRepository modelRepository;
    private final AiProviderRepository providerRepository;
    private final UserAccountService userAccountService;
    private final ObjectMapper objectMapper;

    public ConversationPersistenceService(
            ConversationRepository conversationRepository,
            MessageRepository messageRepository,
            ModelResponseRepository modelResponseRepository,
            ResponseEvaluationRepository evaluationRepository,
            DisagreementRepository disagreementRepository,
            AiModelRepository modelRepository,
            AiProviderRepository providerRepository,
            UserAccountService userAccountService,
            ObjectMapper objectMapper) {
        this.conversationRepository = conversationRepository;
        this.messageRepository = messageRepository;
        this.modelResponseRepository = modelResponseRepository;
        this.evaluationRepository = evaluationRepository;
        this.disagreementRepository = disagreementRepository;
        this.modelRepository = modelRepository;
        this.providerRepository = providerRepository;
        this.userAccountService = userAccountService;
        this.objectMapper = objectMapper;
    }

    /**
     * Finds an existing owner-scoped conversation or creates a new one, then creates or reuses
     * the user message (idempotent when `clientIdempotencyKey` is provided).
     */
    @Transactional
    public PersistedTurn startOrReuseTurn(
            String userId,
            String requestedConversationId,
            String prompt,
            String taskCategory,
            Conversation.Mode mode,
            String documentId,
            String clientIdempotencyKey) {

        String scopedKey = hashScopedIdempotencyKey(userId, clientIdempotencyKey);
        if (scopedKey != null) {
            Optional<Message> existingMsg = messageRepository.findByIdempotencyKey(scopedKey);
            if (existingMsg.isPresent()) {
                Message msg = existingMsg.get();
                Conversation conv = conversationRepository
                        .findByIdAndUserIdAndDeletedAtIsNull(msg.getConversationId(), userId)
                        .orElseThrow(() -> new ApiException(HttpStatus.NOT_FOUND, "Conversation not found."));
                return new PersistedTurn(conv.getId(), msg.getId(), true);
            }
        }

        Conversation conversation = resolveOrCreateConversation(userId, requestedConversationId, prompt, mode);

        Message msg = new Message();
        msg.setConversationId(conversation.getId());
        msg.setSenderType(Message.SenderType.USER);
        msg.setTaskCategory(parseTaskCategory(taskCategory));
        msg.setContent(prompt == null ? "" : prompt.trim());
        msg.setDocumentId(documentId);
        msg.setIdempotencyKey(scopedKey);

        try {
            Message saved = messageRepository.saveAndFlush(msg);
            conversationRepository.save(conversation);
            return new PersistedTurn(conversation.getId(), saved.getId(), false);
        } catch (DataIntegrityViolationException ex) {
            if (scopedKey != null) {
                Optional<Message> raced = messageRepository.findByIdempotencyKey(scopedKey);
                if (raced.isPresent()) {
                    return new PersistedTurn(raced.get().getConversationId(), raced.get().getId(), true);
                }
            }
            throw ex;
        }
    }

    /**
     * Resolves an existing owner-scoped conversation + message for Judge/Debate attachment.
     * If `requestedMessageId` is absent but `requestedConversationId` exists, falls back to the
     * conversation's latest message; otherwise creates a fresh conversation + message.
     */
    @Transactional
    public PersistedTurn resolveTurnForEvaluation(
            String userId,
            String requestedConversationId,
            String requestedMessageId,
            String question,
            Conversation.Mode mode) {

        if (requestedMessageId != null && !requestedMessageId.isBlank()) {
            Message msg = messageRepository.findById(requestedMessageId.trim())
                    .orElseThrow(() -> new ApiException(HttpStatus.NOT_FOUND, "Message not found."));
            Conversation conv = conversationRepository
                    .findByIdAndUserIdAndDeletedAtIsNull(msg.getConversationId(), userId)
                    .orElseThrow(() -> new ApiException(HttpStatus.NOT_FOUND, "Conversation not found."));
            if (conv.getMode() != mode && mode == Conversation.Mode.DEBATE) {
                conv.setMode(Conversation.Mode.DEBATE);
                conversationRepository.save(conv);
            } else if (conv.getMode() == Conversation.Mode.ARENA && mode == Conversation.Mode.COMPARISON) {
                conv.setMode(Conversation.Mode.COMPARISON);
                conversationRepository.save(conv);
            }
            return new PersistedTurn(conv.getId(), msg.getId(), true);
        }

        if (requestedConversationId != null && !requestedConversationId.isBlank()) {
            Conversation conv = conversationRepository
                    .findByIdAndUserIdAndDeletedAtIsNull(requestedConversationId.trim(), userId)
                    .orElseThrow(() -> new ApiException(HttpStatus.NOT_FOUND, "Conversation not found."));
            Optional<Message> latest = messageRepository.findFirstByConversationIdOrderByCreatedAtDesc(conv.getId());
            if (latest.isPresent()) {
                conv.setMode(mode);
                conversationRepository.save(conv);
                return new PersistedTurn(conv.getId(), latest.get().getId(), true);
            }
            return startOrReuseTurn(userId, conv.getId(), question, "general", mode, null, null);
        }

        return startOrReuseTurn(userId, null, question, "general", mode, null, null);
    }

    /**
     * Persists model responses for a specific message and round (1 = Arena/initial, 2 = Debate rebuttal).
     * Deduplicates by (model_id, round_number) so retries never insert duplicate response rows.
     */
    @Transactional
    public void persistModelResponses(
            String userId,
            String messageId,
            int roundNumber,
            List<AIProvider.ProviderResponse> responses) {
        if (messageId == null || messageId.isBlank() || responses == null || responses.isEmpty()) {
            return;
        }
        verifyMessageOwnership(userId, messageId);

        short round = (short) Math.max(1, Math.min(10, roundNumber));
        List<ModelResponse> existing = modelResponseRepository.findByMessageIdOrderByRoundNumberAscCreatedAtAsc(messageId);
        Map<String, ModelResponse> existingByModelAndRound = new HashMap<>();
        for (ModelResponse row : existing) {
            if (row.getRoundNumber() == round) {
                existingByModelAndRound.put(row.getModelId(), row);
            }
        }

        for (AIProvider.ProviderResponse r : responses) {
            if (r == null || r.modelCode() == null || r.modelCode().isBlank()) {
                continue;
            }
            Optional<AiModelEntity> modelOpt = modelRepository.findByModelCode(r.modelCode());
            if (modelOpt.isEmpty()) {
                log.debug("Skipping model_responses persistence for unseeded modelCode={}", r.modelCode());
                continue;
            }
            String dbModelId = modelOpt.get().getId();
            ModelResponse entity = existingByModelAndRound.getOrDefault(dbModelId, new ModelResponse());
            entity.setMessageId(messageId);
            entity.setModelId(dbModelId);
            entity.setRoundNumber(round);
            entity.setStatus(mapStatus(r.status()));
            entity.setResponseText(r.text());
            entity.setErrorCode(truncate(r.errorCode(), 60));
            entity.setLatencyMs((int) Math.min(Integer.MAX_VALUE, Math.max(0L, r.latencyMs())));
            entity.setInputTokens(r.inputTokens());
            entity.setOutputTokens(r.outputTokens());
            entity.setEstimatedCostUsd(BigDecimal.ZERO);
            modelResponseRepository.save(entity);
        }
    }

    /**
     * Persists a structured AI Judge or Debate Verdict evaluation along with its Disagreement rows.
     * Returns the saved evaluation ID (or null if the judge model is not seeded in ai_models).
     */
    @Transactional
    public String persistEvaluation(
            String userId,
            String messageId,
            String judgeModelCode,
            ResponseEvaluation.EvaluationType evaluationType,
            AiJudgeEngine.JudgeEvaluationResult parsed) {
        if (messageId == null || messageId.isBlank() || parsed == null) {
            return null;
        }
        verifyMessageOwnership(userId, messageId);

        Optional<AiModelEntity> judgeModelOpt = modelRepository.findByModelCode(judgeModelCode);
        if (judgeModelOpt.isEmpty()) {
            log.debug("Skipping response_evaluations persistence for unseeded judgeModelCode={}", judgeModelCode);
            return null;
        }

        List<ModelResponse> round1Responses = modelResponseRepository
                .findByMessageIdOrderByRoundNumberAscCreatedAtAsc(messageId).stream()
                .filter(mr -> mr.getRoundNumber() == 1)
                .toList();
        Map<String, String> responseIdByModelId = new HashMap<>();
        for (ModelResponse mr : round1Responses) {
            responseIdByModelId.putIfAbsent(mr.getModelId(), mr.getId());
        }

        List<String> missingInfo = parsed.rubric().stream()
                .map(r -> r.modelDisplayName() + ": " + r.missingInformation())
                .filter(s -> !s.isBlank())
                .toList();

        ResponseEvaluation eval = new ResponseEvaluation();
        eval.setMessageId(messageId);
        eval.setJudgeModelId(judgeModelOpt.get().getId());
        eval.setEvaluationType(evaluationType);
        eval.setRubricJson(writeJsonOrDefault(parsed.rubric(), "[]"));
        eval.setSimilaritiesJson(writeJsonOrDefault(parsed.similarities(), "[]"));
        eval.setMissingInfoJson(writeJsonOrDefault(missingInfo, "[]"));
        eval.setConsolidatedAnswer(parsed.consolidatedAnswer() == null ? "" : parsed.consolidatedAnswer());
        eval.setUncertaintyNotes(parsed.uncertaintyNotes());
        ResponseEvaluation savedEval = evaluationRepository.saveAndFlush(eval);

        if (parsed.disagreements() != null) {
            for (AiJudgeEngine.DisagreementItem d : parsed.disagreements()) {
                Disagreement row = new Disagreement();
                row.setEvaluationId(savedEval.getId());
                row.setTopic(truncate(d.topic() == null || d.topic().isBlank() ? "Difference noted" : d.topic(), 160));
                row.setSeverity(parseSeverity(d.severity()));
                row.setDisagreementType(parseDisagreementType(d.type()));
                row.setExplanation(d.explanation() == null ? "" : d.explanation());
                row.setEvidenceNote(d.evidenceNote());

                List<String> matchedIds = resolveInvolvedResponseIds(d.modelsInvolved(), responseIdByModelId);
                if (!matchedIds.isEmpty()) {
                    row.setModelAResponseId(matchedIds.get(0));
                }
                if (matchedIds.size() > 1) {
                    row.setModelBResponseId(matchedIds.get(1));
                }
                disagreementRepository.save(row);
            }
        }
        return savedEval.getId();
    }

    /**
     * Persists a Document Intelligence Q&A or Summary interaction in a DOCUMENT_QA conversation.
     */
    @Transactional
    public PersistedTurn persistDocumentInteraction(
            String userId,
            String documentId,
            String filename,
            String mode,
            String question,
            String answer,
            String modelCode,
            long latencyMs,
            Integer inputTokens,
            Integer outputTokens) {
        String title = (filename == null || filename.isBlank()) ? "Document Analysis" : filename.trim();
        String promptContent = (question == null || question.isBlank())
                ? ("summarize".equalsIgnoreCase(mode) ? "Summarize " + title : "Document Q&A")
                : question.trim();

        Conversation conv = createConversation(userId, title, Conversation.Mode.DOCUMENT_QA);
        Message msg = new Message();
        msg.setConversationId(conv.getId());
        msg.setSenderType(Message.SenderType.USER);
        msg.setTaskCategory(Message.TaskCategory.DOCUMENT);
        msg.setContent(promptContent);
        msg.setDocumentId(documentId);
        Message savedMsg = messageRepository.saveAndFlush(msg);

        AIProvider.ProviderResponse docResp = new AIProvider.ProviderResponse(
                "gemini", modelCode, "SUCCESS", answer, null, null, latencyMs, inputTokens, outputTokens);
        persistModelResponses(userId, savedMsg.getId(), 1, List.of(docResp));
        return new PersistedTurn(conv.getId(), savedMsg.getId(), false);
    }

    /**
     * Returns full owner-scoped conversation detail (messages, model responses, evaluations, disagreements).
     */
    @Transactional(readOnly = true)
    public ConversationDetailResponse getConversationDetail(String userId, String conversationId) {
        Conversation conv = conversationRepository
                .findByIdAndUserIdAndDeletedAtIsNull(conversationId, userId)
                .orElseThrow(() -> new ApiException(HttpStatus.NOT_FOUND, "Conversation not found."));

        List<Message> messages = messageRepository.findByConversationIdOrderByCreatedAtAsc(conv.getId());
        if (messages.isEmpty()) {
            return new ConversationDetailResponse(ConversationResponse.from(conv), List.of());
        }

        List<String> messageIds = messages.stream().map(Message::getId).toList();
        List<ModelResponse> allResponses = modelResponseRepository.findByMessageIdInOrderByRoundNumberAscCreatedAtAsc(messageIds);
        List<ResponseEvaluation> allEvals = evaluationRepository.findByMessageIdInOrderByCreatedAtDesc(messageIds);

        List<String> evalIds = allEvals.stream().map(ResponseEvaluation::getId).toList();
        Map<String, List<Disagreement>> disagreementsByEval = evalIds.isEmpty()
                ? Map.of()
                : disagreementRepository.findByEvaluationIdInOrderByCreatedAtAsc(evalIds).stream()
                        .collect(Collectors.groupingBy(Disagreement::getEvaluationId));

        Map<String, AiModelEntity> modelsById = modelRepository.findAll().stream()
                .collect(Collectors.toMap(AiModelEntity::getId, m -> m, (a, b) -> a));
        Map<String, String> providerKeyById = providerRepository.findAll().stream()
                .collect(Collectors.toMap(AiProvider::getId, AiProvider::getProviderKey, (a, b) -> a));

        Map<String, List<ModelResponse>> responsesByMsg = allResponses.stream()
                .collect(Collectors.groupingBy(ModelResponse::getMessageId));
        Map<String, List<ResponseEvaluation>> evalsByMsg = allEvals.stream()
                .collect(Collectors.groupingBy(ResponseEvaluation::getMessageId));

        List<MessageDetailDto> msgDtos = messages.stream().map(m -> {
            List<ModelResponseDto> respDtos = responsesByMsg.getOrDefault(m.getId(), List.of()).stream()
                    .map(mr -> {
                        AiModelEntity model = modelsById.get(mr.getModelId());
                        String modelCode = model == null ? mr.getModelId() : model.getModelCode();
                        String displayName = model == null ? mr.getModelId() : model.getDisplayName();
                        String providerKey = model == null ? "unknown" : providerKeyById.getOrDefault(model.getProviderId(), "unknown");
                        return new ModelResponseDto(
                                mr.getId(),
                                modelCode,
                                providerKey,
                                displayName,
                                mr.getRoundNumber(),
                                mr.getStatus().name(),
                                mr.getResponseText(),
                                mr.getErrorCode(),
                                mr.getLatencyMs() == null ? 0 : mr.getLatencyMs(),
                                mr.getInputTokens(),
                                mr.getOutputTokens(),
                                mr.isFavorite(),
                                mr.getCreatedAt()
                        );
                    })
                    .toList();

            List<EvaluationDto> evalDtos = evalsByMsg.getOrDefault(m.getId(), List.of()).stream()
                    .map(ev -> {
                        AiModelEntity judgeModel = modelsById.get(ev.getJudgeModelId());
                        String judgeCode = judgeModel == null ? ev.getJudgeModelId() : judgeModel.getModelCode();
                        String judgeName = judgeModel == null ? ev.getJudgeModelId() : judgeModel.getDisplayName();
                        List<DisagreementDto> dDtos = disagreementsByEval.getOrDefault(ev.getId(), List.of()).stream()
                                .map(d -> new DisagreementDto(
                                        d.getId(),
                                        d.getTopic(),
                                        d.getSeverity().name(),
                                        d.getDisagreementType().name(),
                                        d.getExplanation(),
                                        d.getEvidenceNote() == null ? "" : d.getEvidenceNote(),
                                        List.of()
                                ))
                                .toList();
                        return new EvaluationDto(
                                ev.getId(),
                                judgeCode,
                                judgeName,
                                ev.getEvaluationType().name(),
                                readJsonList(ev.getSimilaritiesJson(), STRING_LIST_TYPE),
                                dDtos,
                                readJsonList(ev.getRubricJson(), RUBRIC_LIST_TYPE),
                                ev.getConsolidatedAnswer(),
                                ev.getUncertaintyNotes() == null ? "" : ev.getUncertaintyNotes(),
                                AiJudgeEngine.DISCLAIMER,
                                ev.getCreatedAt()
                        );
                    })
                    .toList();

            return new MessageDetailDto(
                    m.getId(),
                    m.getSenderType().name(),
                    m.getTaskCategory().name(),
                    m.getContent(),
                    m.getDocumentId(),
                    m.getCreatedAt(),
                    respDtos,
                    evalDtos
            );
        }).toList();

        return new ConversationDetailResponse(ConversationResponse.from(conv), msgDtos);
    }

    private Conversation resolveOrCreateConversation(
            String userId, String requestedId, String prompt, Conversation.Mode mode) {
        if (requestedId != null && !requestedId.isBlank()) {
            return conversationRepository
                    .findByIdAndUserIdAndDeletedAtIsNull(requestedId.trim(), userId)
                    .orElseThrow(() -> new ApiException(HttpStatus.NOT_FOUND, "Conversation not found."));
        }
        String rawTitle = (prompt == null || prompt.isBlank()) ? "Untitled Session" : prompt.trim();
        return createConversation(userId, rawTitle, mode == null ? Conversation.Mode.ARENA : mode);
    }

    private Conversation createConversation(String userId, String rawTitle, Conversation.Mode mode) {
        User user = userAccountService.getActiveUserOrThrow(userId);
        Conversation conv = new Conversation();
        conv.setUser(user);
        conv.setTitle(truncate(rawTitle, 64));
        conv.setMode(mode);
        conv.setPinned(false);
        return conversationRepository.saveAndFlush(conv);
    }

    private void verifyMessageOwnership(String userId, String messageId) {
        Message msg = messageRepository.findById(messageId)
                .orElseThrow(() -> new ApiException(HttpStatus.NOT_FOUND, "Message not found."));
        conversationRepository.findByIdAndUserIdAndDeletedAtIsNull(msg.getConversationId(), userId)
                .orElseThrow(() -> new ApiException(HttpStatus.NOT_FOUND, "Conversation not found."));
    }

    private List<String> resolveInvolvedResponseIds(List<String> modelsInvolved, Map<String, String> responseIdByModelId) {
        if (modelsInvolved == null || modelsInvolved.isEmpty()) return List.of();
        List<String> matched = new ArrayList<>();
        for (String nameOrCode : modelsInvolved) {
            if (nameOrCode == null || nameOrCode.isBlank()) continue;
            modelRepository.findByModelCode(nameOrCode.trim())
                    .map(m -> responseIdByModelId.get(m.getId()))
                    .filter(Objects::nonNull)
                    .ifPresent(id -> {
                        if (!matched.contains(id)) matched.add(id);
                    });
        }
        return matched;
    }

    String hashScopedIdempotencyKey(String userId, String rawKey) {
        if (rawKey == null || rawKey.isBlank()) {
            return null;
        }
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] digest = md.digest((userId + ":" + rawKey.trim()).getBytes(StandardCharsets.UTF_8));
            return HexFormat.of().formatHex(digest);
        } catch (NoSuchAlgorithmException ex) {
            throw new IllegalStateException("SHA-256 unavailable.", ex);
        }
    }

    private Message.TaskCategory parseTaskCategory(String raw) {
        if (raw == null || raw.isBlank()) return Message.TaskCategory.GENERAL;
        return switch (raw.trim().toLowerCase(Locale.ROOT)) {
            case "coding" -> Message.TaskCategory.CODING;
            case "education" -> Message.TaskCategory.EDUCATION;
            case "writing" -> Message.TaskCategory.WRITING;
            case "summarization" -> Message.TaskCategory.SUMMARIZATION;
            case "reasoning" -> Message.TaskCategory.REASONING;
            case "document" -> Message.TaskCategory.DOCUMENT;
            default -> Message.TaskCategory.GENERAL;
        };
    }

    private ModelResponse.Status mapStatus(String raw) {
        if (raw == null) return ModelResponse.Status.ERROR;
        return switch (raw.trim().toUpperCase(Locale.ROOT)) {
            case "SUCCESS" -> ModelResponse.Status.SUCCESS;
            case "PARTIAL" -> ModelResponse.Status.PARTIAL;
            case "CANCELLED" -> ModelResponse.Status.CANCELLED;
            case "TIMEOUT" -> ModelResponse.Status.TIMEOUT;
            case "RATE_LIMITED" -> ModelResponse.Status.RATE_LIMITED;
            default -> ModelResponse.Status.ERROR;
        };
    }

    private Disagreement.Severity parseSeverity(String raw) {
        if (raw == null) return Disagreement.Severity.MEDIUM;
        return switch (raw.trim().toUpperCase(Locale.ROOT)) {
            case "LOW" -> Disagreement.Severity.LOW;
            case "HIGH" -> Disagreement.Severity.HIGH;
            default -> Disagreement.Severity.MEDIUM;
        };
    }

    private Disagreement.DisagreementType parseDisagreementType(String raw) {
        if (raw == null) return Disagreement.DisagreementType.SCOPE_GAP;
        return switch (raw.trim().toUpperCase(Locale.ROOT)) {
            case "CONTRADICTION" -> Disagreement.DisagreementType.CONTRADICTION;
            case "UNSUPPORTED_CLAIM" -> Disagreement.DisagreementType.UNSUPPORTED_CLAIM;
            case "TONE_DIFF" -> Disagreement.DisagreementType.TONE_DIFF;
            default -> Disagreement.DisagreementType.SCOPE_GAP;
        };
    }

    private String writeJsonOrDefault(Object value, String fallback) {
        try {
            return objectMapper.writeValueAsString(value);
        } catch (Exception ex) {
            return fallback;
        }
    }

    private <T> List<T> readJsonList(String raw, TypeReference<List<T>> typeRef) {
        if (raw == null || raw.isBlank()) return List.of();
        try {
            return objectMapper.readValue(raw, typeRef);
        } catch (Exception ex) {
            return List.of();
        }
    }

    private String truncate(String val, int max) {
        if (val == null) return null;
        return val.length() > max ? val.substring(0, max) : val;
    }
}
