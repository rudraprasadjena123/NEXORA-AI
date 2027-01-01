package ai.nexora.entity;

import jakarta.persistence.*;
import org.hibernate.annotations.JdbcTypeCode;
import org.hibernate.type.SqlTypes;
import java.time.Instant;
import java.util.UUID;

@Entity
@Table(name = "response_evaluations")
public class ResponseEvaluation {

    public enum EvaluationType { COMPARISON, JUDGE, DEBATE_VERDICT, CONSENSUS }

    @Id
    @JdbcTypeCode(SqlTypes.CHAR)
    @Column(name = "id", length = 36, nullable = false, updatable = false)
    private String id;

    @JdbcTypeCode(SqlTypes.CHAR)
    @Column(name = "message_id", length = 36, nullable = false)
    private String messageId;

    @JdbcTypeCode(SqlTypes.CHAR)
    @Column(name = "judge_model_id", length = 36, nullable = false)
    private String judgeModelId;

    @Enumerated(EnumType.STRING)
    @Column(name = "evaluation_type", nullable = false)
    private EvaluationType evaluationType;

    @Column(name = "rubric_json", nullable = false, columnDefinition = "JSON")
    private String rubricJson;

    @Column(name = "similarities_json", columnDefinition = "JSON")
    private String similaritiesJson;

    @Column(name = "missing_info_json", columnDefinition = "JSON")
    private String missingInfoJson;

    @Column(name = "consolidated_answer", nullable = false, columnDefinition = "LONGTEXT")
    private String consolidatedAnswer;

    @Column(name = "uncertainty_notes", columnDefinition = "TEXT")
    private String uncertaintyNotes;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    @PrePersist
    void onCreate() {
        if (this.id == null) {
            this.id = UUID.randomUUID().toString();
        }
        if (this.createdAt == null) {
            this.createdAt = Instant.now();
        }
    }

    public String getId() { return id; }
    public String getMessageId() { return messageId; }
    public void setMessageId(String messageId) { this.messageId = messageId; }
    public String getJudgeModelId() { return judgeModelId; }
    public void setJudgeModelId(String judgeModelId) { this.judgeModelId = judgeModelId; }
    public EvaluationType getEvaluationType() { return evaluationType; }
    public void setEvaluationType(EvaluationType evaluationType) { this.evaluationType = evaluationType; }
    public String getRubricJson() { return rubricJson; }
    public void setRubricJson(String rubricJson) { this.rubricJson = rubricJson; }
    public String getSimilaritiesJson() { return similaritiesJson; }
    public void setSimilaritiesJson(String similaritiesJson) { this.similaritiesJson = similaritiesJson; }
    public String getMissingInfoJson() { return missingInfoJson; }
    public void setMissingInfoJson(String missingInfoJson) { this.missingInfoJson = missingInfoJson; }
    public String getConsolidatedAnswer() { return consolidatedAnswer; }
    public void setConsolidatedAnswer(String consolidatedAnswer) { this.consolidatedAnswer = consolidatedAnswer; }
    public String getUncertaintyNotes() { return uncertaintyNotes; }
    public void setUncertaintyNotes(String uncertaintyNotes) { this.uncertaintyNotes = uncertaintyNotes; }
    public Instant getCreatedAt() { return createdAt; }
}
