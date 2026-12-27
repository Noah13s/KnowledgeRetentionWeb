package com.knowledgeretention.app;

import com.getcapacitor.*;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import android.view.WindowManager;
import com.google.ai.edge.litertlm.BenchmarkInfo;

@CapacitorPlugin(name = "OfflineGrader")
public final class OfflineGraderPlugin extends Plugin {
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private OfflineGraderEngine engine;
    private Boolean screenWasKeptAwake;

    // Used only by the connected-device benchmark; restores this activity's prior flag.
    @PluginMethod public void benchmarkAwake(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            boolean enabled = call.getBoolean("enabled", false);
            if (enabled) {
                if (screenWasKeptAwake == null) screenWasKeptAwake = (getActivity().getWindow().getAttributes().flags & WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON) != 0;
                getActivity().getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            } else if (screenWasKeptAwake != null) {
                if (!screenWasKeptAwake) getActivity().getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                screenWasKeptAwake = null;
            }
            call.resolve();
        });
    }

    @PluginMethod public void initialize(PluginCall call) {
        worker.execute(() -> {
            try {
                closeEngine();
                String path = call.getString("path");
                if (path == null) throw new IllegalArgumentException("Missing model file.");
                File model = new File(path).getCanonicalFile();
                File models = new File(getContext().getFilesDir(), "models").getCanonicalFile();
                if (!model.getParentFile().equals(models) || !model.isFile())
                    throw new IllegalArgumentException("The model must be downloaded into this app's models folder.");
                int context = call.getInt("context", 2048), threads = call.getInt("threads", 4);
                if (context < 1024 || context > 32768 || threads < 1 || threads > 16)
                    throw new IllegalArgumentException("Unsupported grading context or thread count.");
                File cache = new File(getContext().getCacheDir(), "offline-grader");
                if (!cache.isDirectory() && !cache.mkdirs()) throw new IllegalStateException("Cannot create model cache.");
                engine = new OfflineGraderEngine(model.getPath(), cache.getPath(), context, threads,
                    call.getString("backend", "cpu"), call.getBoolean("benchmark", false), call.getBoolean("speculative"));
                JSObject result = new JSObject();
                result.put("size", model.length());
                call.resolve(result);
            } catch (Exception e) { call.reject("Could not load the offline model: " + e.getMessage(), e); }
        });
    }

    @PluginMethod public void prepare(PluginCall call) {
        worker.execute(() -> {
            try {
                if (engine == null) throw new IllegalStateException("Load the offline model first.");
                String system = call.getString("system");
                if (system == null) throw new IllegalArgumentException("Missing grading instructions.");
                engine.prepare(system);
                call.resolve();
            } catch (Exception e) { call.reject("Could not prepare the offline grader: " + e.getMessage(), e); }
        });
    }

    @PluginMethod public void grade(PluginCall call) {
        worker.execute(() -> {
            try {
                if (engine == null) throw new IllegalStateException("Load the offline model first.");
                String system = call.getString("system"), data = call.getString("data"), schema = call.getString("schema");
                if (system == null || data == null || schema == null) throw new IllegalArgumentException("Missing grading data.");
                // Fixed budget and sampling are shared with the offline benchmark.
                String text = engine.grade(system, data, schema, 160);
                JSObject result = new JSObject();
                result.put("text", text);
                BenchmarkInfo info = engine.getLastBenchmarkInfo();
                if (info != null) {
                    JSObject timing = new JSObject();
                    timing.put("timeToFirstTokenSeconds", info.getTimeToFirstTokenInSecond());
                    timing.put("prefillTokens", info.getLastPrefillTokenCount());
                    timing.put("decodeTokens", info.getLastDecodeTokenCount());
                    timing.put("prefillTokensPerSecond", info.getLastPrefillTokensPerSecond());
                    timing.put("decodeTokensPerSecond", info.getLastDecodeTokensPerSecond());
                    result.put("timing", timing);
                }
                call.resolve(result);
            } catch (Exception e) { call.reject("The offline grader could not finish: " + e.getMessage(), e); }
        });
    }

    @PluginMethod public void assist(PluginCall call) {
        worker.execute(() -> {
            try {
                if (engine == null) throw new IllegalStateException("Load the offline model first.");
                String system = call.getString("system"), data = call.getString("data");
                if (system == null || data == null || data.length() > 4200)
                    throw new IllegalArgumentException("Invalid assistant request.");
                JSObject result = new JSObject();
                result.put("text", engine.grade(system, data, null, 640));
                call.resolve(result);
            } catch (Exception e) {
                call.reject("The offline assistant could not finish. Try reviewing fewer quizzes.", e);
            }
        });
    }

    @PluginMethod public void release(PluginCall call) {
        worker.execute(() -> { try { closeEngine(); call.resolve(); } catch (Exception e) { call.reject("Could not release the model.", e); } });
    }

    private void closeEngine() { if (engine != null) { OfflineGraderEngine previous = engine; engine = null; previous.close(); } }
    @Override protected void handleOnDestroy() {
        worker.execute(this::closeEngine);
        worker.shutdown();
    }
}
