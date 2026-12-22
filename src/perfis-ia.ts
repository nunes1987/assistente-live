import { randomUUID } from "node:crypto";
import { DEFAULT_PROFILE_ID, requireLlmUrl, sameAddress, updateProfiles } from "./config.ts";
import type { Config, LlmProfile, ProfiledLlm } from "./config.ts";
import { friendlyError, redact } from "./erros.ts";
import { createLlm } from "./llm.ts";
import type { Expression } from "./llm.ts";

const MODELS_TIMEOUT_MS = 10_000;
const MAX_MODELS_BYTES = 5 * 1024 * 1024;
const MAX_MODEL_ID_CHARS = 200;
const MAX_MODELS = 1000;
const NOT_A_LIST = "O provedor não devolveu uma lista de modelos. Confira o endereço ou digite o nome do modelo.";

/** A profile request that cannot be done; the message is shown to the user. */
export class ProfileError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export interface ProfilesState {
  active: string;
  profiles: Array<{ id: string; name: string; baseUrl: string; model: string; hasKey: boolean; keyFromEnv: boolean }>;
}

type Failure = { ok: false; error: string; friendly: string };
export type ModelsResult = { ok: true; models: string[] } | Failure;
export type ProfileTestResult = { ok: true; text: string; expression: Expression } | Failure;

export interface AiProfiles {
  list(): ProfilesState;
  save(body: Record<string, unknown>): ProfilesState & { id: string };
  activate(body: Record<string, unknown>): ProfilesState;
  remove(body: Record<string, unknown>): ProfilesState;
  models(body: Record<string, unknown>): Promise<ModelsResult>;
  test(body: Record<string, unknown>): Promise<ProfileTestResult>;
}

function text(body: Record<string, unknown>, field: string): string {
  const value = body[field];
  if (typeof value !== "string" || value.trim() === "") {
    throw new ProfileError(400, `Campo ${field} deve ser um texto não vazio`);
  }
  return value.trim();
}

function optionalText(body: Record<string, unknown>, field: string): string | undefined {
  const value = body[field];
  if (value !== undefined && typeof value !== "string") {
    throw new ProfileError(400, `Campo ${field} deve ser um texto`);
  }
  return value;
}

// The provider may echo the key, and redact() only knows the common key shapes.
function scrub(value: string, key: string): string {
  return key === "" ? value : value.replaceAll(key, "[oculto]");
}

function failure(raw: string, key: string, friendly: string): Failure {
  return { ok: false, error: redact(scrub(raw, key)), friendly: scrub(friendly, key) };
}

export async function listModels(baseUrl: string, key: string, timeoutMs = MODELS_TIMEOUT_MS): Promise<ModelsResult> {
  try {
    const response = await fetch(`${baseUrl.replace(/\/+$/, "")}/models`, {
      headers: key === "" ? {} : { Authorization: `Bearer ${key}` },
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
      await response.body?.cancel();
      const raw = `LLM HTTP ${response.status}`;
      // friendlyError's 404 text is about a missing model, not a missing list.
      return failure(raw, key, response.status === 404 ? NOT_A_LIST : friendlyError(raw, { baseUrl }));
    }
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of response.body ?? []) {
      size += chunk.length;
      if (size > MAX_MODELS_BYTES) {
        return failure("Resposta grande demais", key, "A lista de modelos é grande demais. Digite o nome do modelo.");
      }
      chunks.push(chunk);
    }
    let data: unknown;
    try {
      data = (JSON.parse(Buffer.concat(chunks).toString("utf8")) as { data?: unknown } | null)?.data;
    } catch {
      // not JSON: same answer as a wrong shape (the parse message would quote the body)
    }
    if (!Array.isArray(data)) return failure("Resposta inválida do provedor", key, NOT_A_LIST);
    const ids = data
      .map((item: unknown) => (item as { id?: unknown } | null)?.id)
      .filter((id): id is string => typeof id === "string" && id !== "" && id.length <= MAX_MODEL_ID_CHARS)
      .filter((id) => key === "" || !id.includes(key));
    return { ok: true, models: [...new Set(ids)].sort().slice(0, MAX_MODELS) };
  } catch (err) {
    const cause = (err as { cause?: { message?: string } }).cause?.message ?? "";
    const raw = `${err instanceof Error ? err.message : String(err)}${cause === "" ? "" : `: ${cause}`}`;
    const friendly = /redirect/i.test(cause)
      ? "O endereço redireciona para outro. Use o endereço final do provedor."
      : friendlyError(raw, { baseUrl });
    return failure(raw, key, friendly);
  }
}

export function createAiProfiles(deps: {
  config: Config;
  path: string;
  configured: () => boolean;
  /** Puts an already written configuration into memory. */
  apply: (next: Config) => void;
  /** System and user prompts of the AI test. */
  testPrompt: () => [string, string];
}): AiProfiles {
  const { config } = deps;
  const envKey = () => process.env.LLM_API_KEY ?? "";
  const find = (id: unknown): LlmProfile | undefined => config.llm.profiles?.find((profile) => profile.id === id);

  function list(): ProfilesState {
    return {
      active: config.llm.activeProfile ?? DEFAULT_PROFILE_ID,
      profiles: (config.llm.profiles ?? []).map(({ id, name, baseUrl, model, apiKey }) => ({
        id,
        name,
        baseUrl,
        model,
        hasKey: apiKey !== "",
        keyFromEnv: id === DEFAULT_PROFILE_ID && envKey() !== "",
      })),
    };
  }

  // File first, then memory.
  function change(mutate: (llm: ProfiledLlm) => void): ProfilesState {
    // Creating config.json here would skip the first-run guide on the next start.
    if (!deps.configured()) throw new ProfileError(409, "Conclua a primeira configuração antes de usar perfis");
    deps.apply(updateProfiles(deps.path, mutate));
    return list();
  }

  function indexOf(llm: ProfiledLlm, id: string): number {
    const index = llm.profiles.findIndex((profile) => profile.id === id);
    if (index < 0) throw new ProfileError(404, "Perfil não encontrado");
    return index;
  }

  function save(body: Record<string, unknown>): ProfilesState & { id: string } {
    const givenId = body.id === undefined ? undefined : text(body, "id");
    const name = text(body, "name");
    const baseUrl = text(body, "baseUrl");
    const model = text(body, "model");
    const typed = (optionalText(body, "apiKey") ?? "").trim();
    if (body.clearKey !== undefined && typeof body.clearKey !== "boolean") {
      throw new ProfileError(400, "Campo clearKey deve ser booleano");
    }
    const id = givenId ?? randomUUID();
    const state = change((llm) => {
      const index = givenId === undefined ? llm.profiles.length : indexOf(llm, givenId);
      const old = llm.profiles[index];
      const same = old !== undefined && sameAddress(old.baseUrl, baseUrl);
      const apiKey = body.clearKey === true ? "" : typed || (same ? old.apiKey : "");
      llm.profiles[index] = { ...old, id, name, baseUrl, model, apiKey };
      if (!same) delete llm.profiles[index].reasoningEffort;
    });
    return { ...state, id };
  }

  function activate(body: Record<string, unknown>): ProfilesState {
    const id = text(body, "id");
    return change((llm) => {
      indexOf(llm, id);
      llm.activeProfile = id;
    });
  }

  function remove(body: Record<string, unknown>): ProfilesState {
    const id = text(body, "id");
    return change((llm) => {
      const index = indexOf(llm, id);
      if (id === llm.activeProfile) {
        throw new ProfileError(409, "Não dá para apagar o perfil em uso. Ative outro antes.");
      }
      llm.profiles.splice(index, 1);
    });
  }

  /** The only place that picks a key for `models` and `test`: a stored key only goes to its own address. */
  function resolveKey(id: unknown, baseUrl: string, typedKey: string | undefined): string {
    if (typedKey) return typedKey;
    const profile = find(id);
    if (profile === undefined || !sameAddress(profile.baseUrl, baseUrl)) return "";
    return profile.id === DEFAULT_PROFILE_ID && envKey() !== "" ? envKey() : profile.apiKey;
  }

  function form(body: Record<string, unknown>): { baseUrl: string; key: string } {
    const baseUrl = requireLlmUrl(text(body, "baseUrl"), "llm.baseUrl");
    return { baseUrl, key: resolveKey(body.id, baseUrl, optionalText(body, "apiKey")?.trim()) };
  }

  async function models(body: Record<string, unknown>): Promise<ModelsResult> {
    const { baseUrl, key } = form(body);
    return listModels(baseUrl, key);
  }

  async function test(body: Record<string, unknown>): Promise<ProfileTestResult> {
    const { baseUrl, key } = form(body);
    const model = text(body, "model");
    const saved = find(body.id);
    const llm = createLlm({
      ...config.llm,
      baseUrl,
      model,
      apiKey: key,
      reasoningEffort: saved !== undefined && sameAddress(saved.baseUrl, baseUrl) ? saved.reasoningEffort : undefined,
    });
    try {
      const reply = await llm.ask(...deps.testPrompt());
      if (reply === null) return failure("LLM não retornou resposta", key, "LLM não retornou resposta");
      return { ok: true, text: scrub(reply.text, key), expression: reply.expression };
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err);
      return failure(raw, key, friendlyError(raw, { baseUrl, model }));
    }
  }

  return { list, save, activate, remove, models, test };
}
