// Desktop validation of the exact vendored inference/sampling code used on Android.
// CPU timings here are not phone timings. Feed JSON lines with prompt and grammar.
#include "cap-llama.h"
#include "cap-completion.h"
#include <iostream>

int main(int argc, char **argv) {
    if (argc < 2) return 2;
    llama_backend_init();
    capllama::llama_cap_context context;
    common_params params;
    params.model.path = argv[1];
    // Optional override reproduces the old Android bridge's hardcoded setting.
    if (argc > 2) params.rope_freq_base = std::stof(argv[2]);
    params.n_ctx = 2048;
    params.n_batch = 512;
    params.n_ubatch = 128;
    params.n_gpu_layers = 0;
    params.cpuparams.n_threads = 4;
    params.cpuparams_batch.n_threads = 4;
    params.ctx_shift = false;
    if (!context.loadModel(params)) return 3;
    for (std::string line; std::getline(std::cin, line);) {
        try {
            const auto options = json::parse(line);
            auto & c = *context.completion;
            c.rewind();
            context.params.prompt = options.at("prompt").get<std::string>();
            context.params.n_predict = options.value("n_predict", 160);
            context.params.sampling.temp = 0;
            context.params.sampling.seed = 42;
            context.params.sampling.penalty_repeat = 1;
            context.params.sampling.grammar = options.value("grammar", std::string());
            if (!c.initSampling()) throw std::runtime_error("Sampler initialization failed");
            c.loadPrompt({});
            if (c.context_full || c.truncated) throw std::runtime_error("Prompt exceeds context");
            c.beginCompletion();
            int generated = 0;
            while (c.has_next_token && generated < context.params.n_predict) {
                auto token = c.nextToken();
                if (token.tok == -1) {
                    if (!c.stopped_eos) throw std::runtime_error("Decode failed");
                    break;
                }
                c.generated_text += common_token_to_piece(context.ctx, token.tok);
                ++generated;
            }
            c.endCompletion();
            std::cout << json({{"id", options.at("id")}, {"text", c.generated_text},
                {"tokens", generated}, {"stopped_eos", c.stopped_eos},
                {"truncated", c.truncated}}).dump() << std::endl;
        } catch (const std::exception & e) {
            context.completion->endCompletion();
            std::cout << json({{"error", e.what()}}).dump() << std::endl;
        }
    }
    return 0;
}
