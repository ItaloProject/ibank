// Exporta perguntas reais (bot_feedback) como candidatas ao dataset de avaliação do robô.
// Sem dados pessoais: não traz user_id, e o texto passa pelo mesmo sanitizador do app.
// Uso: DATABASE_URL=... node --experimental-strip-types scripts/export-eval-candidates.mjs [dias] > candidatos.json
// Revise o arquivo à mão antes de copiar qualquer pergunta para src/lib/ai/eval/dataset.ts.
import postgres from "postgres";
import { redactPii } from "../src/lib/ai/pii.ts";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("Defina DATABASE_URL.");
  process.exit(1);
}
const dias = Math.max(1, Number(process.argv[2]) || 90);
const sql = postgres(url, { max: 1, ssl: "require" });

const rows = await sql`
  SELECT kind, question, COUNT(*)::int AS n, MAX(created_at) AS ultima
  FROM bot_feedback
  WHERE kind IN ('down', 'sem_resposta', 'genio') AND created_at > NOW() - make_interval(days => ${dias})
  GROUP BY kind, question
  ORDER BY n DESC, ultima DESC
  LIMIT 300
`;
await sql.end();

const vistos = new Set();
const out = [];
for (const r of rows) {
  const pergunta = redactPii(String(r.question)).trim().slice(0, 300);
  const chave = pergunta.toLowerCase();
  if (pergunta.length < 4 || vistos.has(chave)) continue;
  vistos.add(chave);
  out.push({ pergunta, tipo: r.kind, ocorrencias: r.n });
}
console.log(JSON.stringify(out, null, 2));
