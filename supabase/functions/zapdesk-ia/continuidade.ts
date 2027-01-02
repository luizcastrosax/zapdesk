// Continuidade da conversa (todos os atendentes): não repetir pergunta e retomar de onde parou.
import { LIC, MSG } from './cadastro.ts';

const DIAS = 60;
// Histórico do contato no canal, mesmo que a conversa anterior tenha sido encerrada.
export const historico = async (sql: any, conv: number) => (await sql`select m.id, m.direction, m.type, m.body, m.author_id, m.created_at from messages m
  join conversations c on c.id = m.conversation_id join conversations a on a.id = ${conv} and a.contact_id = c.contact_id and a.channel_id = c.channel_id
  where m.direction in ('in','out') and m.created_at > now() - make_interval(days => ${DIAS}) order by m.id desc limit 150`).reverse();

const OI = '(?:oi+e?|ol[aá]|opa|bom dia|boa tarde|boa noite|voltei|cheguei|e a[ií]|al[oô]|tudo bem|tudo bom|estou de volta|luiz|castro|mayara)';
const RETORNO = new RegExp(`^\\s*${OI}(?:[\\s,.!?]+${OI})*[\\s,.!?]*$`, 'i');
export const soCumprimentou = (t: string) => RETORNO.test(t || '');

// Versão curta de cada pergunta, para retomar sem repetir o texto inteiro.
const CURTA: Record<string, string> = {
  busca: 'você busca uma renda complementar, somar ao seu negócio, um negócio próprio ou um emprego com salário fixo?',
  perfil: 'você se vê apresentando a solução e formando a sua carteira de clientes?',
  bonificacoes: 'as bonificações da iGreen já eram conhecidas ou são novidade para você?',
  video: 'conseguiu assistir ao vídeo? Ficou claro ou restou alguma dúvida?',
  disposicao: 'um investimento em torno de R$ 200 por mês cabe para você hoje?',
  apresentacao: 'qual dia e horário ficam bons para a apresentação?',
  link: `conseguiu fazer o seu cadastro? O link oficial é este: ${LIC.link.match(/https:\S+/)![0]}`,
  cliente: 'posso fazer a análise gratuita da sua conta de luz?',
  sem_vender: 'posso fazer a análise gratuita da sua conta de luz?',
};
const cap = (t: string) => t[0].toUpperCase() + t.slice(1);
export const curta = (e: string) => CURTA[e] ? cap(CURTA[e]) : '';
const saiu = (b: string, e: string) => !!b && (b.includes(LIC[e].slice(0, 45)) || (!!CURTA[e] && b.includes(CURTA[e].slice(1, 45))));
const pediuFatura = (b: string) => !!b && (b.includes(MSG.fatura.slice(0, 50)) || b.includes(FATURA_CURTA.slice(-40)) || b.includes('Pode me enviar uma foto ou o PDF da fatura?'));
export const FATURA_CURTA = 'Para a sua análise gratuita, falta só a última conta de luz: pode ser uma foto inteira ou o PDF.';
export const jaPediuFatura = (hist: any[]) => hist.some(m => m.direction === 'out' && pediuFatura(m.body));
export const etapaJaFeita = (e: string, hist: any[]) => !!CURTA[e] && hist.some(m => m.direction === 'out' && saiu(m.body, e));

// Cliente voltou só com um "oi": o código retoma exatamente a última pendência.
export function retomar(hist: any[], texto: string) {
  if (!soCumprimentou(texto)) return '';
  const ult = hist.filter(m => m.direction === 'out').at(-1);
  if (!ult || ult.author_id) return '';   // última fala foi do Luiz ou da equipe: a IA lê e continua com as palavras dela
  const e = Object.keys(CURTA).find(k => saiu(ult.body, k));
  if (e) return `Oi, que bom falar com você de novo! Continuando de onde paramos: ${CURTA[e]}`;
  return pediuFatura(ult.body) ? `Oi, que bom falar com você de novo! ${FATURA_CURTA}` : '';
}

// Resposta a cada filtro: tudo que a pessoa disse até a próxima etapa, sem os cumprimentos de retorno.
export function respostaA(e: string, hist: any[]) {
  let dentro = false; const r: string[] = [];
  for (const m of hist) {
    if (m.direction === 'out') { const k = Object.keys(CURTA).find(k => saiu(m.body, k)); if (k) dentro = k === e; }
    else if (dentro && m.body && !soCumprimentou(m.body)) r.push(m.body);
  }
  return r.join(' / ').slice(0, 200);
}

const palavras = (t: string) => new Set(t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().match(/[a-z]{3,}/g) ?? []);
const perguntas = (t: string) => (t.match(/[^.!?\n]+\?/g) ?? []).map(palavras).filter(p => p.size >= 3);
// Pergunta (quase) igual a uma que já foi feita e teve resposta depois.
export function repetida(final: string, hist: any[]) {
  const ultIn = hist.findLastIndex((m: any) => m.direction === 'in');
  const feitas = hist.slice(0, ultIn).filter(m => m.direction === 'out').flatMap(m => perguntas(m.body || ''));
  return perguntas(final).some(p => feitas.some(f => { const c = [...p].filter(w => f.has(w)).length; return c / Math.min(p.size, f.size) >= 0.8 && c / Math.max(p.size, f.size) >= 0.55; }));
}

export function regras(hist: any[], lic: boolean) {
  if (!hist.some(m => m.direction === 'out')) return '';
  const ins = hist.filter(m => m.direction === 'in'), ant = hist.filter(m => m.id < ins.at(-1)?.id).at(-1);
  const h = ant ? (Date.now() - new Date(ant.created_at).getTime()) / 36e5 : 0;
  const ordem = ['busca', 'perfil', 'bonificacoes', 'video', 'disposicao', 'link'], feitas = ordem.filter(e => etapaJaFeita(e, hist));
  return `CONTINUIDADE (vale para toda a conversa)
- Antes de escrever, releia tudo. Esta conversa já começou: nunca reinicie, não se apresente de novo e não volte a uma etapa anterior.
- Não repita pergunta que você já fez nem peça o que a pessoa já informou (nome, cidade, valor, quantidade, interesse, arquivo). Use o que ela disse.
- Se ela não respondeu a uma pergunta, retome uma única vez, mais curto e com outras palavras.
- Se ela mudou de assunto, responda primeiro e depois volte ao ponto em que pararam.${h >= 6 ? `\n- A pessoa voltou depois de ${h >= 48 ? Math.round(h / 24) + ' dias' : Math.round(h) + ' horas'}: dê um "que bom falar com você de novo" curto e continue exatamente de onde pararam.` : ''}${lic && feitas.length ? `\n- Script de licenciado, etapas JÁ FEITAS (não use de novo): ${feitas.map(e => `${e}${respostaA(e, hist) ? ` (ela respondeu: "${respostaA(e, hist)}")` : ' (ainda sem resposta)'}`).join('; ')}. Próxima etapa da ordem: ${ordem.find(e => !feitas.includes(e)) ?? 'nenhuma, só acompanhar o cadastro'}.` : ''}`;
}
