/** Perguntas por dia e por pessoa ao /api/bot/chat; a rajada (20 por minuto) continua na rota. */
export const LIMITE_DIARIO_CHAT = 500;

export const msgLimiteChat = (limite = LIMITE_DIARIO_CHAT) => `Você chegou ao limite de ${limite} perguntas por dia. Volte amanhã.`;
