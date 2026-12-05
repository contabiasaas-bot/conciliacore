import crypto from 'node:crypto';
import type { FiscalDocumentSummary } from '../src/types.js';

function decodeXmlEntities(value: string): string {
  return value
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .trim();
}

function extractFirstTag(xml: string, tagNames: string[]): string {
  for (const tag of tagNames) {
    const pattern = new RegExp(`<(?:[\\w-]+:)?${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/(?:[\\w-]+:)?${tag}>`, 'i');
    const match = pattern.exec(xml);
    if (match && match[1]) {
      const cleaned = decodeXmlEntities(match[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1'));
      if (cleaned) return cleaned;
    }
  }
  return '';
}

function extractSection(xml: string, sectionTag: string): string {
  const pattern = new RegExp(
    `<(?:[\\w-]+:)?${sectionTag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/(?:[\\w-]+:)?${sectionTag}>`,
    'i'
  );
  const match = pattern.exec(xml);
  return match ? match[1] : '';
}

function formatFiscalDate(raw: string): string {
  const clean = raw.trim();
  const isoMatch = /^(\d{4})-(\d{2})-(\d{2})/.exec(clean);
  if (isoMatch) {
    return `${isoMatch[3]}/${isoMatch[2]}/${isoMatch[1]}`;
  }
  const brMatch = /^(\d{2})\/(\d{2})\/(\d{4})/.exec(clean);
  if (brMatch) return clean.slice(0, 10);
  return new Date().toLocaleDateString('pt-BR');
}

function parseAmount(raw: string): number {
  const trimmed = raw.trim();
  if (!trimmed) return 0;
  // Handle both "1234.56" and "1.234,56"
  const normalized = trimmed.includes(',')
    ? trimmed.replace(/\./g, '').replace(',', '.')
    : trimmed;
  const num = Number(normalized);
  return Number.isFinite(num) ? num : 0;
}

export function extractDocumentFromXml(
  xml: string,
  defaultTipo: 'NF-e' | 'NFS-e',
  origem: string
): FiscalDocumentSummary | null {
  if (!xml || !xml.includes('<')) return null;

  const isNfse =
    defaultTipo === 'NFS-e' ||
    /<(?:[\w-]+:)?(NFSe|CompNfse|InfNfse|DPS|infNFSe)\b/i.test(xml);

  const emitSection =
    extractSection(xml, 'emit') ||
    extractSection(xml, 'PrestadorServico') ||
    extractSection(xml, 'Prestador') ||
    xml;

  const emitente =
    extractFirstTag(emitSection, ['xNome', 'RazaoSocial', 'NomeFantasia', 'xFant']) ||
    (isNfse ? 'PRESTADOR NFS-E' : 'EMITENTE NF-E');

  const numero = isNfse
    ? extractFirstTag(xml, ['nNFSe', 'Numero', 'nDPS', 'nDFSe']) || 'S/N'
    : extractFirstTag(xml, ['nNF', 'nCT']) || 'S/N';

  const rawDate = isNfse
    ? extractFirstTag(xml, ['dhEmi', 'DataEmissao', 'dhProc', 'dCompet'])
    : extractFirstTag(xml, ['dhEmi', 'dEmi', 'dhSaiEnt']);

  const rawValue = isNfse
    ? extractFirstTag(xml, ['vLiq', 'ValorLiquidoNfse', 'vServ', 'ValorServicos', 'vBC', 'vNF'])
    : extractFirstTag(xml, ['vNF', 'vPag', 'vProd']);

  const valor = parseAmount(rawValue);
  if (!numero && valor <= 0) return null;

  return {
    id: `doc_${crypto.randomUUID().slice(0, 10)}`,
    tipo: isNfse ? 'NFS-e' : 'NF-e',
    numero,
    emitente: emitente.toUpperCase(),
    data: formatFiscalDate(rawDate),
    valor,
    origem,
  };
}

export function parseEdgeFiscalPayload(
  rawData: unknown,
  defaultTipo: 'NF-e' | 'NFS-e',
  origem: string
): FiscalDocumentSummary[] {
  const docs: FiscalDocumentSummary[] = [];
  if (!rawData) return docs;

  if (typeof rawData === 'string') {
    if (rawData.includes('<')) {
      const parsed = extractDocumentFromXml(rawData, defaultTipo, origem);
      if (parsed) docs.push(parsed);
    }
    return docs;
  }

  const candidateArrays: unknown[] = [];
  if (Array.isArray(rawData)) {
    candidateArrays.push(...rawData);
  } else if (typeof rawData === 'object') {
    const obj = rawData as Record<string, unknown>;
    for (const key of ['xmls', 'notas', 'documentos', 'documents', 'items', 'data', 'notasFiscais']) {
      if (Array.isArray(obj[key])) {
        candidateArrays.push(...(obj[key] as unknown[]));
      }
    }
    if (typeof obj.xml === 'string') {
      candidateArrays.push(obj.xml);
    }
    if (candidateArrays.length === 0 && ('numero' in obj || 'valor' in obj || 'emitente' in obj)) {
      candidateArrays.push(obj);
    }
  }

  for (const entry of candidateArrays) {
    if (typeof entry === 'string') {
      const parsed = extractDocumentFromXml(entry, defaultTipo, origem);
      if (parsed) docs.push(parsed);
    } else if (entry && typeof entry === 'object') {
      const item = entry as Record<string, unknown>;
      const xmlCandidate = String(item.xml || item.xmlContent || item.conteudo || '');
      if (xmlCandidate.includes('<')) {
        const parsed = extractDocumentFromXml(xmlCandidate, defaultTipo, origem);
        if (parsed) {
          docs.push(parsed);
          continue;
        }
      }
      const numero = String(item.numero || item.nNF || item.nNFSe || '').trim();
      const emitente = String(item.emitente || item.xNome || item.prestador || '').trim();
      const rawDate = String(item.data || item.dhEmi || item.dataEmissao || '');
      const valor = parseAmount(String(item.valor ?? item.vNF ?? item.valorServicos ?? '0'));
      if (numero || emitente || valor > 0) {
        docs.push({
          id: `doc_${crypto.randomUUID().slice(0, 10)}`,
          tipo: defaultTipo,
          numero: numero || 'S/N',
          emitente: (emitente || defaultTipo).toUpperCase(),
          data: formatFiscalDate(rawDate),
          valor,
          origem,
        });
      }
    }
  }

  return docs;
}
