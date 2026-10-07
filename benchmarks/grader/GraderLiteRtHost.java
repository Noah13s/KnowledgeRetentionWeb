import com.google.ai.edge.litertlm.*;
import com.knowledgeretention.app.OfflineGraderEngine;
import com.google.gson.*;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.util.*;

/** Local JVM benchmark of the public mobile export. No Android performance claims. */
public final class GraderLiteRtHost {
    public static void main(String[] args) throws Exception {
        Gson gson = new Gson();
        try (OfflineGraderEngine engine = new OfflineGraderEngine(args[0], args[1], 2048, 4)) {
            System.out.println("{\"ready\":true}");
            BufferedReader input = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8));
            for (String line; (line = input.readLine()) != null;) {
                JsonObject request = JsonParser.parseString(line).getAsJsonObject();
                JsonObject output = new JsonObject();
                output.addProperty("id", request.get("id").getAsString());
                long start = System.nanoTime();
                try {
                    output.addProperty("text", engine.grade(request.get("system").getAsString(),
                        request.get("prompt").getAsString(), request.get("schema").toString(), 160));
                    // 0.17.1 does not enable optional BenchmarkInfo. Validate JSON;
                    // report wall-clock timings without inventing token counts.
                } catch (Exception e) {
                    output.addProperty("error", e.toString());
                }
                output.addProperty("elapsedMs", (System.nanoTime() - start) / 1000000);
                System.out.println(gson.toJson(output));
            }
        }
    }
}
