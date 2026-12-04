import { describe, expect, it } from "vitest";
import { LIMITE_DIARIO_CHAT, msgLimiteChat } from "./bot-limites";

describe("limite diário do chat do robô", () => {
  it("são 500 perguntas por dia e a mensagem cita o mesmo número", () => {
    expect(LIMITE_DIARIO_CHAT).toBe(500);
    expect(msgLimiteChat()).toBe("Você chegou ao limite de 500 perguntas por dia. Volte amanhã.");
    expect(msgLimiteChat()).not.toMatch(/\b60\b/);
  });
});
