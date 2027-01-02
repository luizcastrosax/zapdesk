// CPF já cadastrado com outro consultor. Textos aprovados pelo Luiz em 01/01/2027: a IA escolhe o marcador, o código escreve.
// Começa quando sai a resposta rápida /cpfcadastrado (o banco marca o cadastro e devolve a conversa para a IA).
export const AVISO = 'o seu CPF já está cadastrado com outro consultor';
export const TXT: Record<string, string> = {
  cpf_sim: 'Que bom, então você já está no caminho do desconto! Para acompanhar, entre no app iGreen Club com o seu CPF ou fale com o consultor que fez o seu cadastro.',
  cpf_nao: 'Entendo. O melhor é confirmar direto no atendimento oficial da iGreen, com o seu CPF e a conta de luz em mãos. Eles informam a situação e quem fez o cadastro.',
  cpf_trocar: 'Agradeço a confiança! Pelas regras da iGreen, não posso transferir o seu cadastro para mim. O atendimento oficial pode explicar as suas opções.',
};
const saiu = (hist: any[], t: string) => hist.some(m => m.direction === 'out' && m.body?.includes(t));
export const avisado = (hist: any[]) => saiu(hist, AVISO);
export const expandir = (t: string) => { const k = t.match(/\[\[\s*(cpf_(?:sim|nao|trocar))\s*\]\]/i)?.[1].toLowerCase(); return k ? TXT[k] : t; };
export const regra = (hist: any[]) => {
  const uso: Record<string, string> = { cpf_sim: 'ela lembra ou diz que já fez o cadastro ou já é cliente', cpf_nao: 'ela não lembra, não fez, não reconhece ou não sabe quem fez', cpf_trocar: 'ela quer fazer ou continuar com você, trocar de consultor ou cancelar o outro' };
  const livres = Object.keys(uso).filter(k => !saiu(hist, TXT[k]));
  return `O CPF DESTE CLIENTE JÁ ESTÁ CADASTRADO COM OUTRO CONSULTOR DA IGREEN, e ele já foi avisado. O cadastro com você parou: isso vale mais que qualquer outra instrução.
${livres.length ? `Responda usando UM destes marcadores, sozinho na mensagem (o sistema escreve o texto aprovado):\n${livres.map(k => `- [[${k}]]: ${uso[k]}`).join('\n')}` : 'Todos os textos aprovados já foram enviados.'}
- Se nenhum marcador servir, responda em uma ou duas frases curtas, só com isto: o cadastro já existe e quem confirma a situação é o atendimento oficial da iGreen ou o app iGreen Club.
- Se ela só agradecer ou se despedir, agradeça e encerre, sem perguntar nada.
- PROIBIDO: pedir fatura, documento, CPF ou e-mail; mandar cancelar o outro cadastro; falar mal do outro consultor ou dizer o nome dele; oferecer outro produto; prometer transferência, prazo ou desconto; insistir.
- Use passar_humano = true só se ela pedir para falar com uma pessoa, estiver irritada, disser que usaram os dados dela sem autorização ou quiser cadastrar a conta de outra pessoa.`;
};

// E-mail com provedor digitado errado (ex.: sgmail.com): confirma uma vez antes de aceitar.
const PROV = ['gmail.com', 'hotmail.com', 'outlook.com', 'outlook.com.br', 'yahoo.com', 'yahoo.com.br', 'icloud.com', 'live.com', 'bol.com.br', 'uol.com.br', 'terra.com.br', 'hotmail.com.br', 'ymail.com', 'msn.com', 'me.com', 'ig.com.br', 'globo.com', 'aol.com', 'mail.com', 'email.com', 'gmx.com', 'proton.me'];
const dist = (a: string, b: string) => { let p = [...Array(b.length + 1).keys()]; for (let i = 1; i <= a.length; i++) { const n = [i]; for (let j = 1; j <= b.length; j++) n[j] = Math.min(p[j] + 1, n[j - 1] + 1, p[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); p = n; } return p[b.length]; };
export const emailEstranho = (e: string) => { const d = e.toLowerCase().split('@')[1] ?? ''; return !PROV.includes(d) && (/^gmail\./.test(d) || PROV.slice(0, 8).some(p => dist(d, p) <= 2)); };
const PERGUNTA = 'Só para confirmar e não dar erro no cadastro: o seu e-mail é ';
export const confirmarEmail = (e: string) => `${PERGUNTA}${e.toLowerCase()} mesmo? Se tiver alguma letra trocada, me mande o e-mail certo.`;
export const jaConfirmou = (e: string, hist: any[]) => saiu(hist, `${PERGUNTA}${e.toLowerCase()} mesmo?`);
// "sim" logo depois da pergunta vale como confirmação do e-mail perguntado.
export const emailAceito = (texto: string, hist: any[]) => {
  const ult = hist.filter(m => m.direction === 'out').at(-1)?.body ?? '';
  return ult.startsWith(PERGUNTA) && /^\s*(sim|s|isso|isso mesmo|é|e|é sim|e sim|é isso|correto|certo|exato|exatamente|confirmo|está certo|ta certo|tá certo|esse mesmo|é esse|pode ser)\b[\s\p{L}.,!]{0,25}$/iu.test(texto) && !/n[aã]o|errad/i.test(texto) ? ult.slice(PERGUNTA.length).split(' mesmo?')[0] : '';
};

// Cadastro já recolhido. Só o Luiz pede o código de confirmação (respostas rápidas /codigo e /codigochegou); a IA apenas esclarece.
export const pronto = (hist: any[]) => {
  const feito = saiu(hist, 'Seu cadastro está pronto') || saiu(hist, 'Cadastro preenchido!');
  return `${feito ? 'O cadastro deste cliente já foi preenchido. Falta ele ler o contrato e, se concordar, assinar com reconhecimento facial no próprio celular, pelo link que a iGreen envia. Só ele pode assinar. Não peça fatura nem documento. Problema com o link ou a assinatura: passar_humano = true.'
    : 'Este cliente já mandou a fatura e o documento, e o cadastro está sendo preenchido. Não peça nada de novo. Se ele perguntar do andamento ou quiser mudar algo, passar_humano = true.'}
Você NUNCA pede, repete ou confirma código de confirmação.`;
};
// Assunto sensível: a resposta sobre código é sempre fixa. Quem recebeu ou mandou código vai para o Luiz.
const COD = 'É só para a iGreen confirmar que este número é seu. Eu aviso antes de ele chegar e, se você preferir não passar, te mando o link oficial e você mesmo conclui.';
export const codigo = (t: string, hist: any[]) => {
  const fala = /c[óo]digo/i.test(t), num = /(^|\D)\d{3}[\s.-]?\d{3}(?!\d)/.test(t) && !/@|R\$/.test(t);
  if (!fala && !num) return null;
  const feito = saiu(hist, 'Seu cadastro está pronto') || saiu(hist, 'Cadastro preenchido!');
  if (feito) return { texto: 'O seu cadastro já passou dessa etapa. Por segurança, não passe esse código a ninguém, nem para mim. Vou verificar e te respondo por aqui.', motivo: 'cliente falou de código depois do cadastro' };
  if (num || /cheg|receb|veio|mandaram|apareceu|golpe|desconf/i.test(t) || saiu(hist, COD)) return { texto: 'Obrigado por avisar! Vou conferir isso antes de seguir. Por segurança, não envie nenhum código agora e aguarde um instante, por favor.', motivo: 'cliente falou do código de confirmação' };
  return { texto: COD, motivo: '' };
};
