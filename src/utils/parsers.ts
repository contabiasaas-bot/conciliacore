import type { DivergenceItem, RevisorItem } from '../types';

function formatBrDate(raw: string): string {
  const digits = raw.replace(/\D/g, '');
  if (digits.length >= 8) {
    // OFX YYYYMMDD
    if (digits.startsWith('20') || digits.startsWith('19')) {
      return `${digits.slice(6, 8)}/${digits.slice(4, 6)}/${digits.slice(0, 4)}`;
    }
    return `${digits.slice(0, 2)}/${digits.slice(2, 4)}/${digits.slice(4, 8)}`;
  }
  return raw || new Date().toLocaleDateString('pt-BR');
}

function isSuspiciousPersonalSpend(desc: string): string | null {
  const upper = desc.toUpperCase();
  const keywords: Array<[string, string]> = [
    ['CLINICA', 'Despesa clínica/saúde incompatível sem NF vinculada'],
    ['ODONTO', 'Gasto odontológico na conta PJ sem comprovação'],
    ['SUPERMERCADO', 'Compra em supermercado sem cupom fiscal para a atividade'],
    ['SAQUE', 'Saque em espécie sem comprovante de destinação'],
    ['RESTAURANTE', 'Despesa com alimentação sem identificação de evento corporativo'],
    ['FARMACIA', 'Despesa pessoal de farmácia sem vínculo operacional'],
    ['UBER', 'Deslocamento sem relatório de viagem corporativa'],
    ['SHOPPING', 'Compra em varejo sem NF-e emitida para o CNPJ'],
  ];
  for (const [kw, reason] of keywords) {
    if (upper.includes(kw)) return reason;
  }
  return null;
}

export function parseOfxContent(
  content: string,
  defaultAccount: string
): { revisor: RevisorItem[]; divergences: DivergenceItem[] } {
  const revisor: RevisorItem[] = [];
  const divergences: DivergenceItem[] = [];
  const blocks = content.split(/<STMTTRN>/i).slice(1);

  blocks.forEach((block, idx) => {
    const dtMatch = block.match(/<DTPOSTED>([^<\r\n]+)/i);
    const amtMatch = block.match(/<TRNAMT>([^<\r\n]+)/i);
    const memoMatch = block.match(/<MEMO>([^<\r\n]+)/i) || block.match(/<NAME>([^<\r\n]+)/i);

    const date = formatBrDate(dtMatch?.[1]?.trim() || '');
    const amount = Number((amtMatch?.[1] || '0').replace(',', '.'));
    const desc = (memoMatch?.[1] || `MOVIMENTO OFX ${idx + 1}`).trim().toUpperCase();

    if (!Number.isFinite(amount) || amount === 0) return;

    const suspect = isSuspiciousPersonalSpend(desc);
    if (suspect && amount < 0) {
      divergences.push({
        id: `div-ofx-${Date.now()}-${idx}`,
        date,
        desc,
        amount,
        reason: suspect,
        risk: 'Alto · Revisar Sócio',
        status: 'pending',
        target: '',
      });
    } else {
      revisor.push({
        id: `rev-ofx-${Date.now()}-${idx}`,
        date,
        desc,
        amount,
        account: defaultAccount,
        confidence: 'OFX Importado',
        status: 'pending',
      });
    }
  });

  return { revisor, divergences };
}

export function parseStatementCsv(
  content: string,
  defaultAccount: string
): { revisor: RevisorItem[]; divergences: DivergenceItem[] } {
  const revisor: RevisorItem[] = [];
  const divergences: DivergenceItem[] = [];
  const lines = content
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  lines.forEach((line, idx) => {
    const sep = line.includes(';') ? ';' : ',';
    const cols = line.split(sep).map((c) => c.replace(/^"|"$/g, '').trim());
    if (cols.length < 3) return;
    if (idx === 0 && /data|date|valor|amount|hist/i.test(line)) return;

    const date = cols[0] || new Date().toLocaleDateString('pt-BR');
    const desc = (cols[1] || `LANCAMENTO CSV ${idx + 1}`).toUpperCase();
    const rawVal = (cols[2] || '0').replace(/\./g, '').replace(',', '.');
    const amount = Number(rawVal);
    if (!Number.isFinite(amount) || amount === 0) return;

    const suspect = isSuspiciousPersonalSpend(desc);
    if (suspect && amount < 0) {
      divergences.push({
        id: `div-csv-${Date.now()}-${idx}`,
        date,
        desc,
        amount,
        reason: suspect,
        risk: 'Médio · Sem NF-e',
        status: 'pending',
        target: '',
      });
    } else {
      revisor.push({
        id: `rev-csv-${Date.now()}-${idx}`,
        date,
        desc,
        amount,
        account: defaultAccount,
        confidence: 'CSV Importado',
        status: 'pending',
      });
    }
  });

  return { revisor, divergences };
}

export function parseNfeXml(
  xmlText: string,
  fornecedoresAccount: string,
  receitaAccount: string
): RevisorItem[] {
  const items: RevisorItem[] = [];
  const doc = new DOMParser().parseFromString(xmlText, 'text/xml');
  const isNfse = Boolean(
    doc.querySelector('NFSe, CompNfse, InfNfse, DPS, infNFSe')
  );
  const nNF =
    doc.querySelector('ide > nNF, InfNfse > Numero, infNFSe > nNFSe, DPS > infDPS > nDPS')?.textContent?.trim() ||
    'S/N';
  const dhEmi =
    doc.querySelector('ide > dhEmi, ide > dEmi, InfNfse > DataEmissao, infNFSe > dhProc, DPS > infDPS > dhEmi')?.textContent?.trim() ||
    '';
  const emitName =
    doc.querySelector('emit > xNome, PrestadorServico > RazaoSocial, Prestador > xNome')?.textContent?.trim() ||
    (isNfse ? 'PRESTADOR NFS-E' : 'EMITENTE NF-E');
  const destName = doc.querySelector('dest > xNome, TomadorServico > RazaoSocial')?.textContent?.trim() || '';
  const vNFText =
    doc.querySelector('total > ICMSTot > vNF, Valores > ValorServicos, ValoresNfse > ValorLiquidoNfse, vServPrest > vServ, valores > vLiq')?.textContent?.trim() ||
    '0';
  const tpNF = doc.querySelector('ide > tpNF')?.textContent?.trim() || '1';

  const vNF = Number(vNFText.replace(',', '.'));
  if (!Number.isFinite(vNF) || vNF <= 0) return items;

  const isSaida = isNfse || tpNF === '1';
  const dateStr = dhEmi.length >= 10
    ? `${dhEmi.slice(8, 10)}/${dhEmi.slice(5, 7)}/${dhEmi.slice(0, 4)}`
    : new Date().toLocaleDateString('pt-BR');

  items.push({
    id: `xml-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    date: dateStr,
    desc: `${isNfse ? 'NFS-E' : 'NF-E'} ${nNF} · ${isSaida ? (destName || emitName) : emitName}`.toUpperCase(),
    amount: isSaida ? vNF : -vNF,
    account: isSaida ? receitaAccount : fornecedoresAccount,
    confidence: 'XML Fiscal (100%)',
    status: 'pending',
  });

  return items;
}

export interface ParsedBulkClientRow {
  cnpj: string;
  name: string;
  regime: string;
  partners: string[];
}

export function parseBulkClientsCsv(csvText: string): ParsedBulkClientRow[] {
  const lines = csvText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const parsed: ParsedBulkClientRow[] = [];
  lines.forEach((line, idx) => {
    const sep = line.includes(';') ? ';' : ',';
    const cols = line.split(sep).map((c) => c.replace(/^"|"$/g, '').trim());
    if (cols.length < 2) return;
    if (idx === 0 && /cnpj|razao/i.test(line)) return;

    const cnpj = cols[0];
    const name = cols[1];
    const regime = cols[2] || 'Simples Nacional';
    const partners = cols[3]
      ? cols[3].split('|').map((s) => s.trim()).filter(Boolean)
      : ['Sócio Administrador'];

    if (cnpj && name) {
      parsed.push({ cnpj, name, regime, partners });
    }
  });
  return parsed;
}
