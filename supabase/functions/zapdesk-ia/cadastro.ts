// Fluxo de cadastro iGreen (desconto na conta de luz): fatura -> documento e e-mail -> ficha para o administrador preencher.
// Nenhum arquivo é lido por IA. As mensagens fixas foram aprovadas pelo Luiz em 01/01/2027: não reescrever.
// Liga no canal de treino sempre; no canal real só com settings.cadastro_fluxo_real = '1'.
import * as Cpf from './cpf.ts';
export const MSG = {
  fatura: 'O desconto é calculado de acordo com a sua conta de luz. Para eu te passar o valor certo, pode me enviar uma foto inteira ou o PDF da última fatura? A análise é gratuita e sem compromisso.',
  documento: 'Recebi sua fatura, obrigado! Veja como funciona: a distribuidora continua a mesma, sem obra e sem fidelidade. O desconto costuma começar entre 90 e 120 dias após a adesão, podendo chegar a 6 meses. Em algumas regiões, chegam dois boletos: o da distribuidora e o da iGreen.\n\nPara realizarmos o seu cadastro na iGreen, preciso da frente e do verso do seu RG ou CNH e do seu e-mail. Podemos seguir?',
  seguranca: 'Tudo certo, obrigado pela confiança! Agora nós preenchemos o cadastro para você. Para sua segurança: nunca pedimos senha, código, cartão ou Pix para fazer o cadastro.',
  golpe: 'Sua pergunta é muito justa. Você pode pesquisar a iGreen Energy e conferir meu nome como consultor licenciado no site oficial. Envie seus dados somente quando se sentir seguro.',
};
const LINK = 'https://green.igreenenergy.com.br/autoconexao/?id=95334&desc=min';
const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/;
const ASSUNTO = /fatura|conta de (luz|energia)|desconto na (conta|energia)/i;

const abertura = (t: string) => (t.match(/^[\s\S]*?da iGreen\.(?=\s|$)/) ?? [''])[0];
// Antes do pedido aprovado fica só a saudação e a reação curta: frases que já pedem a conta ou fazem outra pergunta saem.
const semPedido = (t: string) => { const oi = abertura(t); return [oi, ...(t.slice(oi.length).match(/[^.!?]+[.!?]+/g) ?? []).map(f => f.trim()).filter(f => !/foto|fatura|imagem|pdf|me (envi|mand)|\?/i.test(f))].filter(Boolean).join(' '); };
export const expandir = (t: string, fatura = MSG.fatura) => /\[\[\s*cpf_/i.test(t) ? Cpf.expandir(t) : /\[\[\s*e_golpe\s*\]\]/i.test(t) ? [abertura(t), MSG.golpe].filter(Boolean).join('\n\n') : t
  .replace(/^([\s\S]*?)\[\[\s*pedir_fatura\s*\]\][\s\S]*$/i, (_, antes) => [semPedido(antes), fatura].filter(Boolean).join(' ')).replace(/\[\[\s*pedir_documento\s*\]\]/gi, MSG.documento);
// O que o cliente digita de número longo (CPF, RG) e e-mail não vai para a IA.
export const mascarar = (t: string) => t.replace(new RegExp(EMAIL, 'g'), '[e-mail informado]').replace(/\d[\d.\-\/ ]{5,}\d/g, '[número omitido]');

export async function ligado(sql: any, x: any) {
  if (x.dados !== 'campanhas_igreen') return false;
  if (x.channel_id === x.canal_id) return true;
  const [s] = await sql`select value from settings where key = 'cadastro_fluxo_real'`;
  return s?.value === '1';
}
const ehFoto = (x: any) => ['image', 'document'].includes(x.type) || (x.channel_id === x.canal_id && x.type === 'text' && /^\s*\[(foto|arquivo)\]\s*$/i.test(x.body || ''));
// Cadastro aberto do contato. Se ele voltou em outra conversa, o cadastro vem junto.
const atual = async (sql: any, conv: number) => {
  const [k] = await sql`select k.* from cadastros_igreen k join conversations c on c.id = k.conversation_id join conversations a on a.id = ${conv} and a.contact_id = c.contact_id and a.channel_id = c.channel_id
    where k.status not in ('concluido','cancelado','enviado') and k.criado_em > now() - interval '60 days' order by k.id desc limit 1`;
  if (k && k.conversation_id !== conv) { await sql`update cadastros_igreen set conversation_id = ${conv} where id = ${k.id}`; k.conversation_id = conv; }
  return k;
};

// Registra o arquivo e o muda para a pasta restrita (só o administrador abre). Roda na chegada, mesmo com humano na conversa.
export async function registrar(sql: any, x: any, conv: number, msgId: number, base: string, chave: string) {
  if (!ehFoto(x)) return;
  let c = await atual(sql, conv);
  if (c?.status === 'outro_consultor') return;
  if (!c) {
    if (x.estado !== 'ia' || x.assignee_id) return;
    const ant = await sql`select body from messages where conversation_id = ${conv} and direction in ('in','out') and id <= ${msgId} order by id desc limit 7`;
    if (!ant.some((m: any) => ASSUNTO.test(m.body || ''))) return;
    await sql`insert into cadastros_igreen (conversation_id, teste, telefone) select ${conv}, ${x.channel_id === x.canal_id}, ct.wa_id from conversations c join contacts ct on ct.id = c.contact_id where c.id = ${conv} on conflict do nothing`;
    c = await atual(sql, conv);
  }
  const tipo = c.status === 'aguardando_fatura' ? 'fatura' : 'documento', pub = `${base}/storage/v1/object/public/zapdesk-media/`;
  let caminho = '';
  if (x.media_url?.startsWith(pub)) {
    const de = x.media_url.slice(pub.length), ext = de.match(/\.[a-z0-9]{2,4}$/i)?.[0] ?? '', para = `restrito/${c.id}/${crypto.randomUUID()}${ext}`;
    const r = await fetch(`${base}/storage/v1/object/move`, { method: 'POST', headers: { apikey: chave, Authorization: 'Bearer ' + chave, 'Content-Type': 'application/json' }, body: JSON.stringify({ bucketId: 'zapdesk-media', sourceKey: de, destinationKey: para }) });
    await r.body?.cancel();
    if (r.ok) { caminho = para; await sql`update messages set media_url = ${pub + para} where id = ${msgId}`; } else console.error('[cadastro] não moveu o arquivo', r.status);
  }
  await sql`insert into cadastros_arquivos (cadastro_id, tipo, caminho, mime) values (${c.id}, ${tipo}, ${caminho}, ${x.media_mime || 'image/jpeg'})`;
}

type Acao = { fim: string } | { regra: string; cad: any } | null;
// Decide o próximo passo. Devolve {fim} se respondeu, {regra} para a IA conversar sabendo o que falta, ou null se não há cadastro.
export async function avancar(sql: any, x: any, conv: number, hist: any[], f: { esperar: () => Promise<unknown>; vale: () => Promise<boolean>; enviar: (t: string) => Promise<void>; passar: (motivo: string, resumo: string) => Promise<void>; transcrever: (id: number) => Promise<void> }): Promise<Acao> {
  const foto = ehFoto(x);
  let c = await atual(sql, conv);
  if (c?.status === 'outro_consultor' || Cpf.avisado(hist)) return { cad: c, regra: Cpf.regra(hist) };
  if (!c) return null;
  if (c.status === 'pronto') return { cad: c, regra: hist.some((m: any) => m.direction === 'out' && m.body?.includes('Seu cadastro está pronto'))
    ? 'O cadastro deste cliente já foi feito. Falta ele assinar pelo link que a iGreen envia. Não peça fatura nem documento. Problema com o link ou a assinatura: passar_humano = true.'
    : 'Este cliente já mandou a fatura e o documento, e a equipe está preenchendo o cadastro. Não peça nada de novo. Se ele perguntar do andamento ou quiser mudar algo, passar_humano = true.' };
  const texto = foto ? '' : String(x.body || '');
  let email = texto.match(EMAIL)?.[0] || Cpf.emailAceito(texto, hist);
  const duvidoso = email && Cpf.emailEstranho(email) && !Cpf.jaConfirmou(email, hist) ? email : '';
  if (duvidoso) email = '';
  if (email) await sql`update cadastros_igreen set email = ${email.toLowerCase()}, atualizado_em = now() where id = ${c.id}`;
  await f.esperar();
  if (!await f.vale()) return { fim: 'descartada' };
  c = await atual(sql, conv);
  const arqs = await sql`select tipo, mime, caminho from cadastros_arquivos where cadastro_id = ${c.id}`;
  const nFat = arqs.filter((a: any) => a.tipo === 'fatura').length, docs = arqs.filter((a: any) => a.tipo === 'documento');
  const duvida = texto.includes('?');
  if (duvidoso && nFat && !duvida) { await f.enviar(Cpf.confirmarEmail(duvidoso)); return { fim: 'confirmou e-mail' }; }
  if (c.status === 'aguardando_fatura') {
    if (!nFat) return null;
    if (duvida) return { cad: c, regra: 'O cliente ACABOU DE MANDAR A FATURA e fez uma pergunta. Responda à pergunta em uma ou duas frases e termine com o marcador [[pedir_documento]].' };
    const h = (new Date().getUTCHours() + 21) % 24;
    const oi = hist.some((m: any) => m.direction === 'out') ? '' : `${h < 12 ? 'Bom dia' : h < 18 ? 'Boa tarde' : 'Boa noite'}, tudo bem? Como você está? Aqui é o Luiz Castro, da iGreen.\n\n`;
    await f.enviar(oi + MSG.documento);
    await sql`update cadastros_igreen set status = 'aguardando_documento', atualizado_em = now() where id = ${c.id}`;
    return { fim: 'pediu documento' };
  }
  // Uma foto só pode já trazer os dois lados: não se pergunta ao cliente; vai como aviso para o administrador conferir.
  const umaFoto = docs.length === 1 && docs[0].mime !== 'application/pdf';
  const falta = [!docs.length ? 'a frente e o verso do RG ou CNH' : '', !c.email ? 'o seu e-mail' : ''].filter(Boolean);
  if (!falta.length && !duvida) {
    await f.enviar(MSG.seguranca);
    await sql`update cadastros_igreen set status = 'pronto', consentimento_em = coalesce(consentimento_em, now()), atualizado_em = now() where id = ${c.id}`;
    const soltos = arqs.filter((a: any) => !a.caminho).length;
    await f.passar('cadastro pronto para preencher', `Arquivos na conversa: ${nFat} da fatura e ${docs.length} do documento.\nE-mail: ${c.email}\nTelefone: ${c.telefone}\nPreencher em: ${LINK}\nDepois de preencher, envie a resposta rápida /cadastropronto.${umaFoto ? '\nVeio só 1 foto do documento: confira se ela mostra frente e verso.' : ''}${soltos && !c.teste ? `\nAtenção: ${soltos} arquivo(s) não foram para a pasta restrita.` : ''}`);
    await f.transcrever(c.id);
    return { fim: 'cadastro pronto' };
  }
  if (foto) {
    await f.enviar(`Recebi, obrigado! Para completar, falta ${falta.join(' e ')}.`);
    return { fim: 'pediu o que falta' };
  }
  return { cad: c, regra: falta.length
    ? `O cliente já mandou a fatura. Ainda falta: ${falta.join(' e ')}. Responda ao que ele disse e, no fim, lembre com leveza o que falta. Se ele só cumprimentou, diga que é bom falar com ele de novo e retome daí. Se ele não quiser seguir, respeite e não insista.`
    : 'O cliente já mandou tudo e fez uma pergunta. Responda a ela e diga que nós vamos preencher o cadastro; não peça mais nada. Use passar_humano = true com motivo "cadastro pronto para preencher".' };
}

export function regras(regra?: string) {
  return `FLUXO DE CADASTRO DA CONTA DE LUZ (vale mais que qualquer outra instrução sobre pedir conta, documento ou passar para o consultor)
Vale quando a pessoa busca desconto na conta de energia. Para outros assuntos, siga o atendimento normal.
- Não seja direto demais. Primeira resposta: a saudação de abertura, acolha o que a pessoa disse e faça UMA pergunta leve (quanto costuma vir a conta, ou a cidade). Não peça a fatura na primeira resposta, a não ser que a pessoa já queira enviar.
- Depois que ela responder, reaja em uma frase curta e neutra ("Entendi, obrigado por informar."), sem comentar economia, e peça a fatura escrevendo o marcador [[pedir_fatura]]. O sistema troca pelo texto aprovado. Não escreva o pedido com as suas palavras e não repita o que ele já diz.
- Se perguntarem se é golpe, se é confiável ou seguro, responda somente com o marcador [[e_golpe]].
- Não peça RG, CNH, CPF nem e-mail por conta própria: o sistema pede depois que a fatura chega.
- Não passe para um humano só porque a pessoa quer o cadastro, a análise ou vai mandar a conta: você mesmo conduz.
- Linguagem próxima, mas profissional. Sem gíria nem expressões como "chutar" ao falar de valores, documentos ou contrato. Não use "pode confiar".
- "[número omitido]" e "[e-mail informado]" são dados que o cliente digitou e o sistema protegeu: não peça de novo nem comente.
${regra ? '\nMOMENTO ATUAL: ' + regra : ''}`;
}

// ---------- Script de licenciado (aprovado em 01/01/2027) ----------
// Liga no treino sempre; no canal real só com settings.licenciado_fluxo_real = '1'. Textos fixos: a IA escolhe o marcador, o código escreve.
const LINK_LIC = 'https://expansao.igreenenergy.com.br/?id=95334&checkout=true&tipolicenca=CONNECT';
export const LIC: Record<string, string> = {
  busca: 'O que você busca hoje: uma renda complementar, somar ao seu negócio atual, começar um negócio próprio ou um emprego com salário fixo?',
  perfil: 'Entendi, obrigado! O licenciado apresenta a solução às pessoas, conecta clientes e constrói a própria carteira. Você estaria disposto a desenvolver esse negócio?',
  bonificacoes: 'Que ótimo! Com uma única licença, você trabalha em várias frentes:\n\n- Conta de energia\n- Celular\n- Seguro veicular\n- Eletroposto\n- Mercado livre e solar\n\nE ganha de duas formas: comissão recorrente, todo mês, enquanto o cliente estiver ativo, e bonificações imediatas em algumas conexões. O resultado depende do seu trabalho.\n\nVocê já conhecia as bonificações da iGreen?',
  video: 'Este vídeo, de uns 8 minutos, mostra como funciona na prática. Assista com calma e depois me conte: ficou claro ou ainda tem alguma dúvida?\n\n[[video:licenciado]]',
  apresentacao: 'Sem problema, é normal ter dúvida no começo. Faço uma apresentação de negócio simples e direta: mostro cada bonificação na prática e respondo a tudo, sem compromisso. Qual dia e horário ficam melhores para você?',
  horario: 'Anotado! Vou confirmar o horário e já retorno por aqui. Até lá, anote as suas dúvidas, porque vamos responder a todas na apresentação.',
  disposicao: 'Que bom! Agora me diga: você estaria disposto a investir, em média, R$ 200 por mês em um negócio em que pode construir renda recorrente e ainda receber bonificações imediatas?',
  total: 'Claro. Em 12x de R$ 197,41, o total é de R$ 2.368,92. À vista, são R$ 1.997. A licença vale por um ano. Ficou alguma dúvida?',
  renovacao: 'A licença vale por um ano e, depois disso, a renovação anual é de R$ 1.197. Ficou alguma dúvida?',
  link: `Perfeito, então vamos começar! A licença vale por um ano e fica em 12x de R$ 197,41. Com ela, você tem:\n\n- Acesso a todas as frentes: energia, celular, seguro veicular, eletroposto, mercado livre e solar\n- Treinamentos online toda semana\n- O meu suporte para começar\n\nO seu cadastro como licenciado é feito neste link oficial da iGreen: ${LINK_LIC}\n\nSe quiser saber o total ou a opção à vista, é só perguntar. E qualquer dúvida no preenchimento, me chame por aqui.`,
  cliente: 'Sem problema, tudo tem seu tempo. Você pode começar como cliente, sem investimento e sem obra, com desconto na sua conta de luz. E, como cliente, você recebe um link de indicação no aplicativo iGreen Club: pode compartilhar com outras pessoas, para que elas também tenham acesso ao desconto, e ainda receber cashback. Quer que eu faça a análise gratuita da sua conta?',
  sem_vender: 'Agradeço a sinceridade. A licença é um negócio próprio, em que o resultado vem de apresentar a solução e atender clientes, então talvez não seja o que você busca agora. Mas você pode economizar: como cliente, tem desconto na conta de luz, sem investimento e sem obra. Quer que eu faça a análise gratuita da sua conta?',
  piramide: 'Sua pergunta é muito justa. A comissão mensal vem dos clientes que usam os serviços. Também existe bônus por indicar novos licenciados, e todas as regras estão no manual oficial da iGreen. Leia antes de decidir.',
  tabela: 'As comissões recorrentes, todo mês, são estas:\n\n- Conta de energia: até 4% do boleto da iGreen\n- Celular: R$ 7 por plano\n- Seguro veicular: 5% do valor mensal\n- Mercado livre e solar: até 2% do boleto\n\nEm projeto de placas solares, são 10% do valor do projeto. As regras completas, inclusive das bonificações imediatas e do eletroposto, estão no manual oficial da iGreen. O resultado depende do seu trabalho, e não há renda garantida.',
};
export async function licLigado(sql: any, x: any) {
  if (x.dados !== 'campanhas_igreen') return false;
  if (x.channel_id === x.canal_id) return true;
  const [s] = await sql`select value from settings where key = 'licenciado_fluxo_real'`;
  return s?.value === '1';
}
const saudacao = () => { const h = (new Date().getUTCHours() + 21) % 24; return `${h < 12 ? 'Bom dia' : h < 18 ? 'Boa tarde' : 'Boa noite'}, tudo bem? Como você está? Aqui é o Luiz Castro, da iGreen.`; };
export const ETAPAS_LIC = [...Object.keys(LIC), 'nenhuma'];
export const textoLic = (etapa: string, primeira: boolean) => !LIC[etapa] ? '' : primeira ? `${saudacao()} ${etapa === 'busca' ? 'Que bom o seu interesse! ' : ''}${LIC[etapa]}` : LIC[etapa];
// Trava da ordem: nenhuma etapa passa sem os filtros. hist = mensagens da conversa; texto = última do cliente.
export function travarLic(etapa: string, hist: any[], texto: string) {
  const ja = (t: string) => hist.some(m => m.direction === 'out' && m.body?.includes(t));
  // Chegou pedindo para ser licenciado: a primeira pergunta é sempre a aprovada (menos quem já é licenciado).
  if (!etapa && !ja('O que você busca hoje') && !ja('constrói a própria carteira') && /(quero|queria|gostaria|ser|virar|tornar|interesse).{0,30}licenciad/i.test(texto) && !/(já|ja) sou|sou licenciad/i.test(texto)) return 'busca';
  if (etapa === 'link' && !ja('você estaria disposto a investir')) etapa = 'disposicao';
  const preco = /quanto|pre[çc]o|valor|custa|investimento|parcela/i.test(texto);   // quem pergunta o preço não fica sem resposta
  if (['bonificacoes', 'video', 'disposicao', 'link'].includes(etapa) && !ja('constrói a própria carteira') && !preco) return 'perfil';
  return etapa;
}
export const ajustarLic = (x: any) => {
  x.instrucoes = x.instrucoes.replace(/6\. Licenciado: [^\n]*/, '6. Licenciado: siga o SCRIPT DE LICENCIADO.');
  x.conhecimento = x.conhecimento.replace(/LICENCIADO \(só se a pessoa perguntar\):[^\n]*/, 'LICENCIADO: siga o SCRIPT DE LICENCIADO.');
  x.passar_quando = x.passar_quando.replace('quiser ser licenciada; ', '');
};
export const regrasLic = () => `SCRIPT DE LICENCIADO (vale mais que qualquer outra instrução sobre licenciado)
Vale só quando a própria pessoa pergunta sobre ser licenciado, trabalhar com a iGreen ou ter renda com ela. Nunca puxe o assunto.
O objetivo é fechar o cadastro pelo WhatsApp. A apresentação de negócio é só para quem ainda tem dúvida.
Preencha sempre o campo lic_etapa. Quando ele não for "nenhuma", o sistema envia o texto aprovado daquela etapa no lugar da sua mensagem. UMA etapa por resposta, nesta ordem, sem repetir etapa já feita:
1. busca (FILTRO 1): primeira pergunta. Use sempre que a pessoa chegar falando de ser licenciado e ainda não tiver dito o que busca.
2. perfil (FILTRO 2): depois que ela disser o que busca. Nunca pule.
3. bonificacoes: se ela disser sim ao perfil.
4. video: depois que ela responder se já conhecia ou não as bonificações.
5. disposicao (FILTRO 3): quando disser que entendeu, gostou ou quer começar, ou na primeira vez que perguntar o preço.
6. link: quando responder sim a disposicao, quiser se cadastrar ou perguntar de novo o valor exato. Este texto já traz o valor e o link oficial.
Em qualquer resumo, só o que a pessoa disse: não suponha cidade nem outro dado.
DESVIOS
- apresentacao: tem interesse, mas está com dúvida, não entendeu ou pede mais explicação. Dúvida simples e pontual você mesmo responde (lic_etapa nenhuma) e pergunta se ficou claro; se continuar em dúvida, use apresentacao.
- horario: só depois de apresentacao, quando ela disser o dia ou o horário. Escreva em resumo o dia, o horário e o que ela busca.
- total: perguntou o total ou o valor à vista. renovacao: perguntou se renova, o que acontece depois de um ano ou se paga de novo. Nunca esconda nem desvie dessas perguntas, e não fale de renovação se a pessoa não perguntar.
- tabela: pediu os percentuais ou valores das comissões. piramide: perguntou se é pirâmide.
- cliente: achou caro, está sem dinheiro ou não pode entrar agora. Não insista no preço nem ofereça desconto na licença. sem_vender: respondeu que quer emprego ou salário fixo, disse não ao perfil, ou quer renda sem vender nem indicar.
- nenhuma: qualquer outra mensagem ou outro assunto. Responda em uma ou duas frases, só com o que você sabe. Não fale de preço, apresentação nem cadastro de licenciado com as suas palavras: use a etapa certa.
Nunca prometa ganho nem cite quanto alguém recebe. Não fale do Summit neste assunto, a não ser que a pessoa pergunte do evento.
Se ela aceitar a análise da conta depois de cliente ou sem_vender, use lic_etapa nenhuma e siga o FLUXO DE CADASTRO com [[pedir_fatura]].
Não use passar_humano durante o script: depois de horario ou link o sistema passa sozinho.`;
