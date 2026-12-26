// Optional live runner: send each dataset case to an OpenAI-compatible
// chat endpoint (Ollama, LM Studio, or any hosted provider you choose)
// and collect outputs in the recorded-output shape runEval consumes.
// The API key, if any, comes from the environment and is never stored.

export function buildChatRequest(testCase, model) {
  const messages = Array.isArray(testCase.messages)
    ? testCase.messages
    : [
        ...(testCase.system ? [{ role: "system", content: String(testCase.system) }] : []),
        { role: "user", content: String(testCase.input ?? testCase.prompt ?? "") },
      ];
  return { model, messages, temperature: 0 };
}

export function parseChatResponse(json) {
  const choice = json?.choices?.[0];
  const output = choice?.message?.content ?? choice?.text ?? null;
  if (output == null) throw new Error("endpoint response has no choices[0].message.content");
  return {
    output: String(output),
    tokens: json?.usage?.total_tokens ?? null,
  };
}

export async function runLive(dataset, options = {}) {
  const baseUrl = String(options.baseUrl ?? "http://127.0.0.1:11434/v1").replace(/\/$/, "");
  const model = options.model;
  if (!model) throw new Error("model is required for a live run");
  const fetchImpl = options.fetchImpl ?? fetch;
  const outputs = {};
  for (const testCase of dataset) {
    const started = Date.now();
    const response = await fetchImpl(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(options.apiKey ? { authorization: `Bearer ${options.apiKey}` } : {}),
      },
      body: JSON.stringify(buildChatRequest(testCase, model)),
    });
    if (!response.ok) {
      throw new Error(`endpoint returned ${response.status} for case ${testCase.id}`);
    }
    const parsed = parseChatResponse(await response.json());
    outputs[testCase.id] = { ...parsed, latencyMs: Date.now() - started };
  }
  return outputs;
}
