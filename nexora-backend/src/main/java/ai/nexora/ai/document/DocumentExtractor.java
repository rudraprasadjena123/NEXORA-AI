package ai.nexora.ai.document;

import org.apache.tika.Tika;
import org.apache.tika.exception.EncryptedDocumentException;
import org.apache.tika.exception.TikaException;
import org.apache.tika.exception.WriteLimitReachedException;
import org.apache.tika.metadata.Metadata;
import org.apache.tika.metadata.TikaCoreProperties;
import org.apache.tika.parser.AutoDetectParser;
import org.apache.tika.parser.ParseContext;
import org.apache.tika.sax.BodyContentHandler;
import org.springframework.stereotype.Service;
import org.xml.sax.SAXException;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

/**
 * Production Document Intelligence validation, Apache Tika magic-byte detection,
 * bounded extraction (PDF/DOCX/TXT/MD/CSV), ZIP-bomb mitigation, and chunking service.
 */
@Service
public class DocumentExtractor {

    public static final long MAX_BYTES = 10L * 1024L * 1024L;
    public static final int MAX_EXTRACTED_CHARS = 500_000;
    public static final int MAX_CHUNKS = 200;
    static final long MAX_DOCX_UNCOMPRESSED_BYTES = 25L * 1024L * 1024L;
    static final int MAX_ZIP_ENTRIES = 1_000;

    public static final Set<String> ALLOWED_MIMES = Set.of(
            "application/pdf",
            "text/plain",
            "text/markdown",
            "text/x-markdown",
            "text/csv",
            "application/csv",
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    );

    private static final String DOCX_MIME =
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

    private final Tika tika = new Tika();
    private final AutoDetectParser parser = new AutoDetectParser();

    public record TextChunk(int index, String content, int tokenEstimate) {}

    public record ExtractedDocument(
            String sanitizedFilename,
            String detectedMimeType,
            long sizeBytes,
            String sha256Checksum,
            String extractedText,
            boolean truncated,
            List<TextChunk> chunks
    ) {}

    public void validateUpload(String detectedMimeType, long sizeBytes) {
        if (sizeBytes <= 0 || sizeBytes > MAX_BYTES) {
            throw new IllegalArgumentException("File size must be between 1 byte and 10 MB.");
        }
        String normalized = normalizeMime(detectedMimeType);
        if (normalized.isEmpty() || !ALLOWED_MIMES.contains(normalized)) {
            throw new IllegalArgumentException("Unsupported file type. Allowed: PDF, DOCX, TXT, Markdown, CSV.");
        }
    }

    public ExtractedDocument extractAndChunk(byte[] content, String rawFilename, String declaredMimeType) {
        if (content == null || content.length == 0) {
            throw new IllegalArgumentException("Uploaded document is empty.");
        }
        if (content.length > MAX_BYTES) {
            throw new IllegalArgumentException("File size must be between 1 byte and 10 MB.");
        }

        String safeName = sanitizeFilename(rawFilename);
        String detectedMime = detectMimeType(content, safeName);
        String normalizedMime = normalizeMime(detectedMime);

        // Guard against disguised plain-text / binary spoofing when extension claims PDF or DOCX
        String lowerName = safeName.toLowerCase(Locale.ROOT);
        if (lowerName.endsWith(".pdf") || "application/pdf".equals(normalizedMime)) {
            if (!hasPdfMagicBytes(content)) {
                throw new IllegalArgumentException("Uploaded file does not match a valid PDF signature (%PDF-).");
            }
            normalizedMime = "application/pdf";
        } else if (lowerName.endsWith(".docx") || DOCX_MIME.equals(normalizedMime)) {
            validateDocxArchiveSafety(content);
            normalizedMime = DOCX_MIME;
        } else if ("application/zip".equals(normalizedMime)
                || "application/octet-stream".equals(normalizedMime)
                || "application/x-msdownload".equals(normalizedMime)
                || "application/x-sh".equals(normalizedMime)) {
            throw new IllegalArgumentException("Unsupported or disguised binary file type.");
        }

        // Only allow declared text subtypes if Tika detected text/plain
        if ("text/plain".equals(normalizedMime) && declaredMimeType != null) {
            String declared = normalizeMime(declaredMimeType);
            if ("text/markdown".equals(declared) || "text/csv".equals(declared)) {
                normalizedMime = declared;
            }
        }

        validateUpload(normalizedMime, content.length);

        String extracted;
        boolean truncated = false;
        if (normalizedMime.startsWith("text/")) {
            String rawText = new String(content, StandardCharsets.UTF_8);
            if (rawText.indexOf('\0') >= 0) {
                throw new IllegalArgumentException("Text document contains unexpected binary content.");
            }
            if (rawText.length() > MAX_EXTRACTED_CHARS) {
                extracted = rawText.substring(0, MAX_EXTRACTED_CHARS);
                truncated = true;
            } else {
                extracted = rawText;
            }
        } else {
            ExtractionOutcome outcome = parseWithTika(content, safeName, normalizedMime);
            extracted = outcome.text();
            truncated = outcome.truncated();
        }

        String cleaned = stripControlChars(extracted).trim();
        if (cleaned.isEmpty()) {
            throw new IllegalArgumentException("Document contains no extractable text.");
        }

        List<TextChunk> chunks = chunk(cleaned, 3500);
        return new ExtractedDocument(
                safeName,
                normalizedMime,
                content.length,
                sha256Hex(content),
                cleaned,
                truncated,
                chunks
        );
    }

    public String detectMimeType(byte[] content, String safeFilename) {
        try {
            return tika.detect(content, safeFilename);
        } catch (Exception ex) {
            throw new IllegalArgumentException("Unable to detect document file type.", ex);
        }
    }

    private record ExtractionOutcome(String text, boolean truncated) {}

    private ExtractionOutcome parseWithTika(byte[] content, String safeFilename, String mimeType) {
        BodyContentHandler handler = new BodyContentHandler(MAX_EXTRACTED_CHARS);
        Metadata metadata = new Metadata();
        metadata.set(TikaCoreProperties.RESOURCE_NAME_KEY, safeFilename);
        metadata.set(Metadata.CONTENT_TYPE, mimeType);
        ParseContext context = new ParseContext();

        boolean truncated = false;
        try (InputStream stream = new ByteArrayInputStream(content)) {
            parser.parse(stream, handler, metadata, context);
        } catch (WriteLimitReachedException ex) {
            truncated = true;
        } catch (EncryptedDocumentException ex) {
            throw new IllegalArgumentException("Password-protected or encrypted documents are not supported.", ex);
        } catch (SAXException | TikaException | IOException ex) {
            if (WriteLimitReachedException.isWriteLimitReached(ex)) {
                truncated = true;
            } else {
                throw new IllegalArgumentException("Unable to extract text from the uploaded document.", ex);
            }
        }
        return new ExtractionOutcome(handler.toString(), truncated);
    }

    void validateDocxArchiveSafety(byte[] content) {
        boolean hasContentTypes = false;
        boolean hasWordDocument = false;
        long totalUncompressed = 0L;
        int entryCount = 0;

        byte[] buffer = new byte[8192];
        try (ZipInputStream zis = new ZipInputStream(new ByteArrayInputStream(content))) {
            ZipEntry entry;
            while ((entry = zis.getNextEntry()) != null) {
                entryCount++;
                if (entryCount > MAX_ZIP_ENTRIES) {
                    throw new IllegalArgumentException("DOCX archive contains too many entries.");
                }
                String name = entry.getName();
                if (name == null || name.contains("..") || name.startsWith("/") || name.startsWith("\\")) {
                    throw new IllegalArgumentException("DOCX archive contains an unsafe entry path.");
                }
                if ("[Content_Types].xml".equals(name)) {
                    hasContentTypes = true;
                } else if ("word/document.xml".equals(name)) {
                    hasWordDocument = true;
                }
                if (!entry.isDirectory()) {
                    int read;
                    while ((read = zis.read(buffer)) != -1) {
                        totalUncompressed += read;
                        if (totalUncompressed > MAX_DOCX_UNCOMPRESSED_BYTES) {
                            throw new IllegalArgumentException("DOCX archive expands beyond the maximum safe size limit.");
                        }
                    }
                }
                zis.closeEntry();
            }
        } catch (IllegalArgumentException ex) {
            throw ex;
        } catch (IOException ex) {
            throw new IllegalArgumentException("Uploaded file is not a valid DOCX archive.", ex);
        }

        if (!hasContentTypes || !hasWordDocument) {
            throw new IllegalArgumentException("Uploaded file does not match a valid DOCX structure.");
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
        for (int pos = 0; pos < clean.length() && index < MAX_CHUNKS; pos += maxChars) {
            int end = Math.min(clean.length(), pos + maxChars);
            String slice = clean.substring(pos, end);
            result.add(new TextChunk(index++, slice, Math.max(1, slice.length() / 4)));
        }
        return result;
    }

    public String neutralizePromptDelimiters(String raw) {
        if (raw == null || raw.isEmpty()) {
            return "";
        }
        return raw.replaceAll("(?i)<\\s*/?\\s*(document_data|untrusted_document)\\s*>", "[document_data_tag]");
    }

    public String sha256Hex(byte[] data) {
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            return HexFormat.of().formatHex(md.digest(data));
        } catch (NoSuchAlgorithmException ex) {
            throw new IllegalStateException("SHA-256 digest unavailable.", ex);
        }
    }

    private String normalizeMime(String mime) {
        if (mime == null) return "";
        String lower = mime.trim().toLowerCase(Locale.ROOT);
        int semi = lower.indexOf(';');
        return (semi >= 0 ? lower.substring(0, semi) : lower).trim();
    }

    private String stripControlChars(String raw) {
        if (raw == null || raw.isEmpty()) return "";
        StringBuilder sb = new StringBuilder(raw.length());
        for (int i = 0; i < raw.length(); i++) {
            char c = raw.charAt(i);
            if (c == '\n' || c == '\r' || c == '\t' || c >= 0x20) {
                sb.append(c);
            }
        }
        return sb.toString();
    }
}
