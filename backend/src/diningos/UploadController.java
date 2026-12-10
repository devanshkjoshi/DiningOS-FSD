package diningos;

import com.sun.net.httpserver.HttpExchange;
import java.io.IOException;

final class UploadController {
    private UploadController() {}

    static void handle(HttpExchange x) throws IOException {
        if (!HttpUtil.preflightOrRejectOrigin(x, "GET, OPTIONS")) return;
        String path = x.getRequestURI().getPath();
        String[] segs = path.split("/");
        try {
            if (segs.length != 5 || !"uploads".equals(segs[2])) {
                HttpUtil.sendError(x, 404, "NOT_FOUND", "File not found.");
                return;
            }
            UploadService.UploadedFile file = UploadService.read(segs[3], segs[4]);
            ApiResponse.sendBytes(x, 200, file.contentType(), file.bytes());
        } catch (Exception e) {
            HttpUtil.handleException(x, "uploads.get.failed", e);
        }
    }
}
