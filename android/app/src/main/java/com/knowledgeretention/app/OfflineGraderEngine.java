package com.knowledgeretention.app;

import com.google.ai.edge.litertlm.*;
import java.util.Collections;

/** Offline text grading. This class is also exercised by the desktop SDK benchmark. */
public final class OfflineGraderEngine implements AutoCloseable {
    private final Engine engine;
    private final boolean benchmark;
    private BenchmarkInfo lastBenchmarkInfo;
    private Conversation preparedConversation;
    private String preparedSystem;

    public OfflineGraderEngine(String path, String cacheDir, int contextSize, int threads) {
        this(path, cacheDir, contextSize, threads, "cpu", false, null);
    }

    public OfflineGraderEngine(String path, String cacheDir, int contextSize, int threads,
            String backend, boolean benchmark, Boolean speculative) {
        if (!backend.equals("cpu") && !backend.equals("gpu")) throw new IllegalArgumentException("Unsupported backend.");
        this.benchmark = benchmark;
        ExperimentalFlags.INSTANCE.setEnableBenchmark(benchmark);
        ExperimentalFlags.INSTANCE.setEnableSpeculativeDecoding(speculative);
        Backend accelerator = backend.equals("gpu") ? new Backend.GPU() : new Backend.CPU(threads, null);
        engine = new Engine(new EngineConfig(path, accelerator,
            null, null, contextSize, null, cacheDir));
        try {
            engine.initialize();
        } catch (RuntimeException e) {
            try { engine.close(); } catch (RuntimeException closeError) { e.addSuppressed(closeError); }
            throw e;
        }
    }

    private ConversationConfig config(String system, int budget, boolean prefill) {
        return new ConversationConfig(Contents.Companion.of(system),
            Collections.emptyList(), Collections.emptyList(), new SamplerConfig(1, 1.0, 0.0, 42),
            false, null, Collections.emptyMap(), null, prefill, budget, new ThinkingConfig(false, 0), true);
    }

    public void prepare(String system) {
        if (preparedConversation != null && system.equals(preparedSystem)) return;
        clearPreparation();
        preparedConversation = engine.createConversation(config(system, 160, true));
        preparedSystem = system;
    }

    public String grade(String system, String data, String schema, int budget) {
        Conversation ready = preparedConversation != null && system.equals(preparedSystem) ? preparedConversation : null;
        if (ready == null) clearPreparation();
        preparedConversation = null;
        preparedSystem = null;
        // Keep the model resident but give each answer a fresh conversation and sampler.
        // A prepared conversation contains only the system preface and is consumed once.
        try (Conversation conversation = ready != null ? ready : engine.createConversation(config(system, budget, false))) {
            String text = conversation.sendMessage(data, Collections.emptyMap(), null, null, null,
                budget, new ThinkingConfig(false, 0), schema == null ? null : ResponseFormat.json(schema)).getContents().toString();
            lastBenchmarkInfo = benchmark ? conversation.getBenchmarkInfo() : null;
            return text;
        }
    }

    public BenchmarkInfo getLastBenchmarkInfo() { return lastBenchmarkInfo; }

    private void clearPreparation() {
        if (preparedConversation != null) { preparedConversation.close(); preparedConversation = null; preparedSystem = null; }
    }

    @Override public void close() { clearPreparation(); engine.close(); }
}
