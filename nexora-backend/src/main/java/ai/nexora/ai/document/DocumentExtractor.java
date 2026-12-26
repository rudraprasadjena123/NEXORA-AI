package ai.nexora.ai.document;

import org.springframework.stereotype.Service;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;

/**
 * Document Intelligence validation & token-aware chunking service.
 * Pair with Apache Tika (tika-core + tika-parsers-standard-package) to verify
 * magic-byte MIME types before extracting PDF/DOCX/TXT content.
 */
@Service
public class DocumentExtractor {

    public static final long MAX_BYTES = 10L * 1024L * 1024L;
    public static final Set<String> ALLOWED_MIMES = Set.of(
            "application/pdf",
            "text/plain",
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    );

    public record TextChunk(int index, String content, int tokenEstimate) {}

    public void validateUpload(String detectedMimeType, long sizeBytes) {
        if (sizeBytes <= 0 || sizeBytes > MAX_BYTES) {
            throw new IllegalArgumentException("File size must be between 1 byte and 10 MB.");
        }
        if (detectedMimeType == null || !ALLOWED_MIMES.contains(detectedMimeType.toLowerCase())) {
            throw new IllegalArgumentException("Unsupported file type. Allowed: PDF, TXT, DOCX.");
        }
    }

    public boolean hasPdfMagicBytes(byte[] content) {
        return content != null
                && content.length >= 5
                && content[0] == 0x25
                && content[1] == 0x50
                && content[2] == 0x44
                && content[3] == 0x46
                && content[4] == 0x2D;
    }

    public String sanitizeFilename(String rawName) {
        if (rawName == null || rawName.isBlank()) return "document";
        String cleaned = rawName
                .replaceAll("[^a-zA-Z0-9._-]", "_")
                .replaceAll("\\.{2,}", "_")
                .replaceAll("^_+", "");
        if (cleaned.isEmpty()) return "document";
        return cleaned.length() > 120 ? cleaned.substring(0, 120) : cleaned;
    }

    public List<TextChunk> chunk(String rawText, int maxChars) {
        if (maxChars <= 0) {
            throw new IllegalArgumentException("maxChars must be positive.");
        }
        String clean = rawText == null ? "" : rawText.replace("\r\n", "\n").trim();
        List<TextChunk> result = new ArrayList<>();
        int index = 0;
        for (int pos = 0; pos < clean.length() && index < 200; pos += maxChars) {
            int end = Math.min(clean.length(), pos + maxChars);
            String slice = clean.substring(pos, end);
            result.add(new TextChunk(index++, slice, Math.max(1, slice.length() / 4)));
        }
        return result;
    }
}
