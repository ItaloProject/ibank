/**
 * Sessão de treino ao vivo: lê as falas de TREINO_IN (JSON: { bot: "investidor" | "genio", turnos: string[] }),
 * conversa com o assistente e grava as respostas em TREINO_OUT. Sem as variáveis, não roda.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { describe, it } from "vitest";
import { SessaoGenio, SessaoInvestidor } from "./harness";

const entrada = process.env.TREINO_IN;

describe.skipIf(!entrada)("treino ao vivo", () => {
  it("conversa", () => {
    const { bot, turnos } = JSON.parse(readFileSync(entrada!, "utf8")) as { bot: "investidor" | "genio"; turnos: string[] };
    const sessao = bot === "genio" ? new SessaoGenio() : new SessaoInvestidor();
    const linhas = turnos.map((fala, i) => {
      const r = sessao.falar(fala);
      return `### ${i + 1}. ${fala}\n_rota: ${r.rota}_\n\n${r.bot}\n`;
    });
    writeFileSync(process.env.TREINO_OUT ?? "/tmp/treino-out.md", linhas.join("\n"));
  });
});
