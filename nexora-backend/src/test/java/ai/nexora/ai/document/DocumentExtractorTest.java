package ai.nexora.ai.document;

import org.junit.jupiter.api.Test;
import java.nio.charset.StandardCharsets;

import static org.junit.jupiter.api.Assertions.*;

class DocumentExtractorTest {

    private final DocumentExtractor extractor = new DocumentExtractor();

    @Test
    void validatesAllowedMimeAndSize() {
        assertDoesNotThrow(() -> extractor.validateUpload("application/pdf", 1024));
        assertThrows(IllegalArgumentException.class, () -> extractor.validateUpload("application/x-sh", 1024));
        assertThrows(IllegalArgumentException.class, () -> extractor.validateUpload("text/plain", 0));
        assertThrows(IllegalArgumentException.class,
                () -> extractor.validateUpload("text/plain", DocumentExtractor.MAX_BYTES + 1));
    }

    @Test
    void checksPdfMagicBytesAndSanitizesFilename() {
        assertTrue(extractor.hasPdfMagicBytes("%PDF-1.7".getBytes(StandardCharsets.US_ASCII)));
        assertFalse(extractor.hasPdfMagicBytes("FAKEPDF".getBytes(StandardCharsets.US_ASCII)));
        assertEquals("etc_passwd", extractor.sanitizeFilename("../../etc/passwd"));
    }

    @Test
    void rejectsNonPositiveChunkSize() {
        assertThrows(IllegalArgumentException.class, () -> extractor.chunk("hello", 0));
        assertEquals(2, extractor.chunk("abcdef", 4).size());
    }
}
