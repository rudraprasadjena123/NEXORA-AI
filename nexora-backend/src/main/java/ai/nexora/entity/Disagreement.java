package ai.nexora.entity;

import jakarta.persistence.*;
import org.hibernate.annotations.JdbcTypeCode;
import org.hibernate.type.SqlTypes;
import java.time.Instant;
import java.util.UUID;

@Entity
@Table(name = "disagreements")
public class Disagreement {

    public enum Severity { LOW, MEDIUM, HIGH }
    public enum DisagreementType { CONTRADICTION, UNSUPPORTED_CLAIM, SCOPE_GAP, TONE_DIFF }

    @Id
    @JdbcTypeCode(SqlTypes.CHAR)
    @Column(name = "id", length = 36, nullable = false, updatable = false)
    private String id;

    @JdbcTypeCode(SqlTypes.CHAR)
    @Column(name = "evaluation_id", length = 36, nullable = false)
    private String evaluationId;

    @Column(name = "topic", nullable = false, length = 160)
    private String topic;

    @Enumerated(EnumType.STRING)
    @Column(name = "severity", nullable = false)
    private Severity severity;

    @Enumerated(EnumType.STRING)
    @Column(name = "disagreement_type", nullable = false)
    private DisagreementType disagreementType;

    @JdbcTypeCode(SqlTypes.CHAR)
    @Column(name = "model_a_response_id", length = 36)
    private String modelAResponseId;

    @JdbcTypeCode(SqlTypes.CHAR)
    @Column(name = "model_b_response_id", length = 36)
    private String modelBResponseId;

    @Column(name = "explanation", nullable = false, columnDefinition = "TEXT")
    private String explanation;

    @Column(name = "evidence_note", columnDefinition = "TEXT")
    private String evidenceNote;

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
    public String getEvaluationId() { return evaluationId; }
    public void setEvaluationId(String evaluationId) { this.evaluationId = evaluationId; }
    public String getTopic() { return topic; }
    public void setTopic(String topic) { this.topic = topic; }
    public Severity getSeverity() { return severity; }
    public void setSeverity(Severity severity) { this.severity = severity; }
    public DisagreementType getDisagreementType() { return disagreementType; }
    public void setDisagreementType(DisagreementType disagreementType) { this.disagreementType = disagreementType; }
    public String getModelAResponseId() { return modelAResponseId; }
    public void setModelAResponseId(String modelAResponseId) { this.modelAResponseId = modelAResponseId; }
    public String getModelBResponseId() { return modelBResponseId; }
    public void setModelBResponseId(String modelBResponseId) { this.modelBResponseId = modelBResponseId; }
    public String getExplanation() { return explanation; }
    public void setExplanation(String explanation) { this.explanation = explanation; }
    public String getEvidenceNote() { return evidenceNote; }
    public void setEvidenceNote(String evidenceNote) { this.evidenceNote = evidenceNote; }
    public Instant getCreatedAt() { return createdAt; }
}
