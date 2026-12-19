import { copyFileSync, existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";

export const MAX_PERSONA_CHARS = 8000;

function normalize(text: string): string {
  return text.replace(/\r\n/g, "\n");
}

export function validatePersona(text: unknown): string {
  if (typeof text !== "string") throw new Error("Personalidade inválida: o texto deve ser uma string");
  const normalized = normalize(text);
  if (normalized.trim() === "") throw new Error("Personalidade inválida: o texto não pode ficar vazio");
  if (normalized.length > MAX_PERSONA_CHARS) {
    throw new Error(`Personalidade inválida: o texto deve ter no máximo ${MAX_PERSONA_CHARS} caracteres`);
  }
  return normalized;
}

export function fallbackPersona(botName: string): string {
  return `Você é o ${botName}, o assistente simpático e brincalhão da live.`;
}

export function loadPersona(
  path: string,
  templatePath: string,
  botName: string,
  warn: (message: string) => void = (message) => console.warn(message),
): string {
  try {
    if (!existsSync(path)) copyFileSync(templatePath, path);
    let text = normalize(readFileSync(path, "utf8"));
    if (text.trim() === "") throw new Error("o arquivo está vazio");
    if (text.length > MAX_PERSONA_CHARS) {
      text = text.slice(0, MAX_PERSONA_CHARS);
      warn(`A personalidade em ${path} passou do limite de ${MAX_PERSONA_CHARS} caracteres; usando só o começo do arquivo.`);
    }
    return text;
  } catch (err) {
    warn(`Não foi possível carregar a personalidade de ${path}: ${err instanceof Error ? err.message : String(err)}. Usando a personalidade padrão.`);
    return fallbackPersona(botName);
  }
}

export function savePersona(path: string, text: unknown): string {
  const normalized = validatePersona(text);
  const tmp = `${path}.tmp`;
  try {
    writeFileSync(tmp, normalized, "utf8");
    renameSync(tmp, path);
  } catch (err) {
    try {
      rmSync(tmp, { force: true });
    } catch {
      // ignora erro da limpeza e relança a falha original
    }
    throw err;
  }
  return normalized;
}
