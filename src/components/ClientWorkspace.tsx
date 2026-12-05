import React, { useMemo, useState } from 'react';
import {
  ArrowLeft,
  ArrowLeftRight,
  Check,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  FileText,
  Landmark,
  Lock,
  Plus,
  RefreshCw,
  Sparkles,
  Unlock,
  Upload,
  X,
} from 'lucide-react';
import type {
  BankExtractTransaction,
  ClientCompany,
  DivergenceItem,
  FiscalDocumentSummary,
  RevisorItem,
  SyncNotasResponse,
} from '../types';
import { apiRequest, ApiError } from '../utils/api';
import { pullBankExtrato, syncFiscalDocuments } from '../utils/bankIntegrations';
import { parseNfeXml, parseOfxContent, parseStatementCsv } from '../utils/parsers';

type ExtractProvider = 'inter' | 'asaas' | 'cora';

function getCompetenceDateRange(comp: string): { start: string; end: string } {
  const parts = comp.split('/');
  if (parts.length === 2) {
    const month = Number(parts[0]);
    const year = Number(parts[1]);
    if (month >= 1 && month <= 12 && year >= 2000 && year <= 2100) {
      const mm = String(month).padStart(2, '0');
      const lastDay = String(new Date(Date.UTC(year, month, 0)).getUTCDate()).padStart(2, '0');
      return { start: `${year}-${mm}-01`, end: `${year}-${mm}-${lastDay}` };
    }
  }
  return { start: '2026-11-01', end: '2026-11-30' };
}

function parseDateToUtcMs(raw: string): number | null {
  const trimmed = raw.trim();
  const brMatch = trimmed.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (brMatch) {
    return Date.UTC(Number(brMatch[3]), Number(brMatch[2]) - 1, Number(brMatch[1]));
  }
  const isoMatch = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) {
    return Date.UTC(Number(isoMatch[1]), Number(isoMatch[2]) - 1, Number(isoMatch[3]));
  }
  return null;
}

function getExtractProviderLabel(provider: ExtractProvider): string {
  if (provider === 'asaas') return 'Asaas';
  if (provider === 'cora') return 'Cora';
  return 'Banco Inter';
}

interface ClientWorkspaceProps {
  token: string;
  client: ClientCompany;
  onBack: () => void;
  onUpdateClient: (
    next: ClientCompany,
    auditAction?: string,
    competence?: string
  ) => Promise<void>;
  onLogAction: (actionType: string, summary: string, competence?: string) => Promise<void>;
  onToast: (msg: string, type?: 'success' | 'error' | 'warning' | 'info') => void;
}

export const ClientWorkspace: React.FC<ClientWorkspaceProps> = ({
  token,
  client,
  onBack,
  onUpdateClient,
  onLogAction,
  onToast,
}) => {
  const [subtab, setSubtab] = useState<'revisor' | 'divergences' | 'files' | 'config'>('revisor');
  const [competence, setCompetence] = useState('11/2026');
  const [offlineFallback, setOfflineFallback] = useState(false);

  // Manual entry
  const [manualDate, setManualDate] = useState('25/11/2026');
  const [manualDesc, setManualDesc] = useState('');
  const [manualAmount, setManualAmount] = useState('');
  const [manualAccount, setManualAccount] = useState(
    client.chartOfAccounts[0] || '3.1.02.004 - Energia Elétrica'
  );

  // Divergences selection
  const [selectedDivIds, setSelectedDivIds] = useState<string[]>([]);
  const [batchPartner, setBatchPartner] = useState(client.partners[0] || 'Sócio Principal');

  // Config
  const [newPartner, setNewPartner] = useState('');
  const [newAccount, setNewAccount] = useState('');
  const [classifying, setClassifying] = useState(false);

  // Sincronização SEFAZ / NFS-e e Extrato Bancário
  const [syncingNotas, setSyncingNotas] = useState(false);
  const [syncedFiscalDocs, setSyncedFiscalDocs] = useState<FiscalDocumentSummary[]>([]);
  const [syncNotasFeedback, setSyncNotasFeedback] = useState<SyncNotasResponse | null>(null);

  const initialRange = getCompetenceDateRange('11/2026');
  const [extractProvider, setExtractProvider] = useState<ExtractProvider>('inter');
  const [dataInicio, setDataInicio] = useState(initialRange.start);
  const [dataFim, setDataFim] = useState(initialRange.end);
  const [loadingExtrato, setLoadingExtrato] = useState(false);
  const [bankTransactions, setBankTransactions] = useState<BankExtractTransaction[]>([]);
  const [extratoFeedback, setExtratoFeedback] = useState<string | null>(null);
  const [extratoIsError, setExtratoIsError] = useState(false);
  const [confirmedMatchMap, setConfirmedMatchMap] = useState<Record<string, string>>({});

  // Modal de Desmembramento de Taxa
  const [splitFeeItem, setSplitFeeItem] = useState<RevisorItem | null>(null);
  const [splitFeeRateInput, setSplitFeeRateInput] = useState('2.5');
  const [splittingFee, setSplittingFee] = useState(false);

  const isLocked = Boolean(client.lockedCompetences?.[competence]);
  const pendingDivCount = client.divergences.filter((d) => d.status !== 'resolved').length;
  const rulesCount = Object.keys(client.memoryRules || {}).length;

  const fiscalCandidates = useMemo<FiscalDocumentSummary[]>(() => {
    const map = new Map<string, FiscalDocumentSummary>();
    for (const doc of syncedFiscalDocs) {
      map.set(doc.id, doc);
    }
    if (map.size === 0) {
      for (const item of client.revisorItems) {
        if (
          item.confidence.includes('NF-e') ||
          item.confidence.includes('NFS-e') ||
          item.confidence.includes('XML')
        ) {
          const isNfse = item.confidence.includes('NFS-e');
          const parts = item.desc.split('·').map((s) => s.trim());
          const numberPart = parts[0]?.replace(/^(NF-e|NFS-e)\s*/i, '').trim() || item.id;
          const emitentePart = parts[1] || item.desc;
          map.set(item.id, {
            id: item.id,
            tipo: isNfse ? 'NFS-e' : 'NF-e',
            numero: numberPart,
            emitente: emitentePart,
            data: item.date,
            valor: Math.abs(item.amount),
            origem: item.confidence,
          });
        }
      }
    }
    return Array.from(map.values());
  }, [syncedFiscalDocs, client.revisorItems]);

  const autoMatchResult = useMemo(() => {
    const txMatches: Record<
      string,
      { doc: FiscalDocumentSummary; dayDiff: number; confirmed: boolean }
    > = {};
    const docMatches: Record<
      string,
      { tx: BankExtractTransaction; dayDiff: number; confirmed: boolean }
    > = {};

    const usedTxIds = new Set<string>();
    const usedDocIds = new Set<string>();

    // Preserve already confirmed pairings first
    for (const tx of bankTransactions) {
      const confirmedDocId = confirmedMatchMap[tx.id] || tx.matchedFiscalId;
      if (!confirmedDocId) continue;
      const doc = fiscalCandidates.find((d) => d.id === confirmedDocId);
      if (!doc) continue;
      const txMs = parseDateToUtcMs(tx.rawDate || tx.data);
      const docMs = parseDateToUtcMs(doc.data);
      const dayDiff =
        txMs !== null && docMs !== null ? Math.round(Math.abs(txMs - docMs) / 86400000) : 0;
      usedTxIds.add(tx.id);
      usedDocIds.add(doc.id);
      txMatches[tx.id] = { doc, dayDiff, confirmed: true };
      docMatches[doc.id] = { tx, dayDiff, confirmed: true };
    }

    // Rank candidate pairs with equal absolute value (tolerance R$ 0.05) and date proximity <= 5 days
    const candidates: Array<{
      tx: BankExtractTransaction;
      doc: FiscalDocumentSummary;
      dayDiff: number;
      amountDiff: number;
    }> = [];

    for (const tx of bankTransactions) {
      if (usedTxIds.has(tx.id)) continue;
      const txMs = parseDateToUtcMs(tx.rawDate || tx.data);
      const txAbs = Math.abs(tx.valor);
      if (txAbs <= 0) continue;

      for (const doc of fiscalCandidates) {
        if (usedDocIds.has(doc.id)) continue;
        const docAbs = Math.abs(doc.valor);
        const amountDiff = Math.abs(txAbs - docAbs);
        if (amountDiff > 0.05) continue;

        const docMs = parseDateToUtcMs(doc.data);
        if (txMs === null || docMs === null) continue;
        const dayDiff = Math.round(Math.abs(txMs - docMs) / 86400000);
        if (dayDiff <= 5) {
          candidates.push({ tx, doc, dayDiff, amountDiff });
        }
      }
    }

    candidates.sort((a, b) => a.dayDiff - b.dayDiff || a.amountDiff - b.amountDiff);

    for (const pair of candidates) {
      if (usedTxIds.has(pair.tx.id) || usedDocIds.has(pair.doc.id)) continue;
      usedTxIds.add(pair.tx.id);
      usedDocIds.add(pair.doc.id);
      const confirmed = Boolean(pair.tx.conciliado);
      txMatches[pair.tx.id] = { doc: pair.doc, dayDiff: pair.dayDiff, confirmed };
      docMatches[pair.doc.id] = { tx: pair.tx, dayDiff: pair.dayDiff, confirmed };
    }

    const totalMatched = Object.keys(txMatches).length;
    const unconfirmedMatched = Object.values(txMatches).filter((m) => !m.confirmed).length;

    return { txMatches, docMatches, totalMatched, unconfirmedMatched };
  }, [bankTransactions, fiscalCandidates, confirmedMatchMap]);

  async function handleToggleLock() {
    const nextLocked = !isLocked;
    const updated: ClientCompany = {
      ...client,
      lockedCompetences: {
        ...client.lockedCompetences,
        [competence]: nextLocked,
      },
    };
    await onUpdateClient(
      updated,
      nextLocked ? `COMPETENCIA_ENCERRADA (${competence})` : `COMPETENCIA_REABERTA (${competence})`,
      competence
    );
    onToast(
      nextLocked
        ? `Competência ${competence} encerrada e gravada no cofre.`
        : `Competência ${competence} reaberta para ajustes.`,
      nextLocked ? 'warning' : 'success'
    );
  }

  async function handleUpdateRevisorAccount(itemId: string, account: string) {
    if (isLocked) return onToast('Competência travada. Reabra para editar.', 'error');
    const updated: ClientCompany = {
      ...client,
      revisorItems: client.revisorItems.map((r) => (r.id === itemId ? { ...r, account } : r)),
    };
    await onUpdateClient(updated, 'CONTA_CONTABIL_EDITADA', competence);
    onToast(`Conta atualizada para ${account}.`, 'info');
  }

  async function handleMemorizeRule(item: RevisorItem) {
    const updated: ClientCompany = {
      ...client,
      memoryRules: {
        ...client.memoryRules,
        [item.desc]: item.account,
      },
    };
    await onUpdateClient(updated, `REGRA_MEMORIZADA: ${item.desc}`, competence);
    onToast(`Regra memorizada: "${item.desc}" → ${item.account}`, 'success');
  }

  function handleOpenSplitFeeModal(item: RevisorItem) {
    if (isLocked) return onToast('Competência travada. Reabra para editar.', 'error');
    setSplitFeeItem(item);
    setSplitFeeRateInput('2.5');
  }

  const splitFeeCalculation = useMemo(() => {
    if (!splitFeeItem) {
      return {
        valid: false,
        rate: 0,
        netAmount: 0,
        feeAmount: 0,
        grossAmount: 0,
      };
    }
    const netAmount = Math.abs(splitFeeItem.amount);
    const parsed = Number(splitFeeRateInput.replace(',', '.'));
    if (!Number.isFinite(parsed) || parsed <= 0 || parsed >= 100) {
      return {
        valid: false,
        rate: Number.isFinite(parsed) ? parsed : 0,
        netAmount,
        feeAmount: 0,
        grossAmount: netAmount,
      };
    }
    const grossAmount = Number((netAmount / (1 - parsed / 100)).toFixed(2));
    const feeAmount = Number((grossAmount - netAmount).toFixed(2));
    return {
      valid: true,
      rate: parsed,
      netAmount,
      feeAmount,
      grossAmount,
    };
  }, [splitFeeItem, splitFeeRateInput]);

  async function handleConfirmSplitFee(e: React.FormEvent) {
    e.preventDefault();
    if (!splitFeeItem) return;
    if (isLocked) return onToast('Competência travada. Reabra para editar.', 'error');
    if (!splitFeeCalculation.valid) {
      return onToast('Informe uma porcentagem de taxa válida entre 0,01% e 99,99%.', 'warning');
    }

    setSplittingFee(true);
    try {
      const { rate, feeAmount, grossAmount } = splitFeeCalculation;
      const feeAccount =
        client.chartOfAccounts.find((a) => a.includes('Tarifas')) ||
        '3.1.05.002 - Tarifas Bancárias e Cartão';

      const updatedItems: RevisorItem[] = [];
      for (const r of client.revisorItems) {
        if (r.id === splitFeeItem.id) {
          updatedItems.push({
            ...r,
            amount: splitFeeItem.amount < 0 ? -grossAmount : grossAmount,
            confidence: `100% (Bruto Desmembrado ${rate.toString().replace('.', ',')}%)`,
            status: 'approved',
          });
          updatedItems.push({
            id: `fee-${Date.now()}`,
            date: splitFeeItem.date,
            desc: `TAXA / DESCONTO (${rate.toString().replace('.', ',')}%) - ${splitFeeItem.desc}`,
            amount: -feeAmount,
            account: feeAccount,
            confidence: '100% (Taxa Desmembrada)',
            status: 'approved',
          });
        } else {
          updatedItems.push(r);
        }
      }

      await onUpdateClient(
        { ...client, revisorItems: updatedItems },
        `DESMEMBRAMENTO_TAXA (${rate}% · Taxa R$ ${feeAmount.toFixed(2)} · Bruto R$ ${grossAmount.toFixed(2)})`,
        competence
      );
      setSplitFeeItem(null);
      onToast(
        `Taxa de R$ ${feeAmount.toLocaleString('pt-BR', { minimumFractionDigits: 2 })} (${rate.toString().replace('.', ',')}%) desmembrada!`,
        'success'
      );
    } finally {
      setSplittingFee(false);
    }
  }

  async function handleApproveItem(item: RevisorItem) {
    if (isLocked) return onToast('Competência travada. Reabra para editar.', 'error');
    const updated: ClientCompany = {
      ...client,
      revisorItems: client.revisorItems.map((r) =>
        r.id === item.id ? { ...r, status: 'approved' } : r
      ),
    };
    await onUpdateClient(updated, `LANCAMENTO_APROVADO: ${item.desc}`, competence);
    onToast('Lançamento aprovado.', 'success');
  }

  async function handleApproveAll() {
    if (isLocked) return onToast('Competência travada. Reabra para editar.', 'error');
    const updated: ClientCompany = {
      ...client,
      revisorItems: client.revisorItems.map((r) => ({ ...r, status: 'approved' })),
    };
    await onUpdateClient(updated, 'APROVACAO_EM_LOTE_REVISOR', competence);
    onToast('Todos os lançamentos foram aprovados!', 'success');
  }

  async function handleRunClassification() {
    if (isLocked) return onToast('Competência travada.', 'error');
    if (client.revisorItems.length === 0) return;
    setClassifying(true);
    try {
      const res = await apiRequest<{ items: RevisorItem[]; engine: string }>('/api/ai/classify', {
        method: 'POST',
        token,
        body: {
          items: client.revisorItems,
          chartOfAccounts: client.chartOfAccounts,
        },
      });
      await onUpdateClient(
        { ...client, revisorItems: res.items },
        `CLASSIFICACAO_AUTOMATICA (${res.engine})`,
        competence
      );
      onToast(`Classificação concluída via ${res.engine}.`, 'success');
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Erro ao classificar.', 'error');
    } finally {
      setClassifying(false);
    }
  }

  async function handleAddManualItem(e: React.FormEvent) {
    e.preventDefault();
    if (isLocked) return onToast('Competência travada. Reabra para lançar.', 'error');
    const amount = Number(manualAmount.replace(',', '.'));
    if (!manualDesc.trim() || !Number.isFinite(amount) || amount === 0) {
      return onToast('Informe histórico e valor válido.', 'warning');
    }
    const nextItem: RevisorItem = {
      id: `man-${Date.now()}`,
      date: manualDate || '25/11/2026',
      desc: manualDesc.trim().toUpperCase(),
      amount,
      account: manualAccount,
      confidence: 'Manual',
      status: 'approved',
    };
    await onUpdateClient(
      { ...client, revisorItems: [nextItem, ...client.revisorItems] },
      `LANCAMENTO_MANUAL: ${nextItem.desc}`,
      competence
    );
    setManualDesc('');
    setManualAmount('');
    onToast('Lançamento manual salvo no cofre!', 'success');
  }

  async function handleReclassifyDivergence(itemId: string, target: string) {
    if (isLocked) return onToast('Competência travada. Reabra para reclassificar.', 'error');
    const updated: ClientCompany = {
      ...client,
      divergences: client.divergences.map((d) =>
        d.id === itemId ? { ...d, status: 'resolved', target } : d
      ),
    };
    await onUpdateClient(updated, `RECLASSIFICACAO_SOCIO (${target})`, competence);
    onToast(`Enviado para "${target}".`, 'success');
  }

  async function handleBatchReclassify(type: 'Adiantamento a Sócio' | 'Pró-Labore') {
    if (isLocked) return onToast('Competência travada.', 'error');
    if (selectedDivIds.length === 0) {
      return onToast('Selecione ao menos um item.', 'warning');
    }
    const label = `${type === 'Adiantamento a Sócio' ? 'Adiantamento' : 'Pró-Labore'} (${batchPartner})`;
    const updated: ClientCompany = {
      ...client,
      divergences: client.divergences.map((d) =>
        selectedDivIds.includes(d.id) ? { ...d, status: 'resolved', target: label } : d
      ),
    };
    await onUpdateClient(
      updated,
      `RECLASSIFICACAO_LOTE (${selectedDivIds.length} itens -> ${label})`,
      competence
    );
    setSelectedDivIds([]);
    onToast(`${selectedDivIds.length} item(ns) reclassificado(s)!`, 'success');
  }

  async function handleFileImport(file: File | undefined, kind: 'ofx' | 'csv' | 'xml') {
    if (!file) return;
    if (isLocked) return onToast('Competência travada. Reabra para importar.', 'error');
    const text = await file.text();
    const defaultAccount = client.chartOfAccounts[0] || '1.1.01.001 - Banco Conta Movimento';
    const fornAccount =
      client.chartOfAccounts.find((a) => a.includes('Fornecedores')) || defaultAccount;
    const recAccount =
      client.chartOfAccounts.find((a) => a.includes('Receita')) || defaultAccount;

    let addedRev: RevisorItem[] = [];
    let addedDiv: DivergenceItem[] = [];

    if (kind === 'ofx') {
      const parsed = parseOfxContent(text, defaultAccount);
      addedRev = parsed.revisor;
      addedDiv = parsed.divergences;
    } else if (kind === 'csv') {
      const parsed = parseStatementCsv(text, defaultAccount);
      addedRev = parsed.revisor;
      addedDiv = parsed.divergences;
    } else {
      addedRev = parseNfeXml(text, fornAccount, recAccount);
    }

    if (addedRev.length === 0 && addedDiv.length === 0) {
      onToast(
        `Não foram encontrados registros válidos em "${file.name}". Confira o formato (${kind.toUpperCase()}).`,
        'warning'
      );
      return;
    }

    const updated: ClientCompany = {
      ...client,
      revisorItems: [...addedRev, ...client.revisorItems],
      divergences: [...addedDiv, ...client.divergences],
    };

    await onUpdateClient(
      updated,
      `IMPORTACAO_${kind.toUpperCase()} (${addedRev.length} revisor, ${addedDiv.length} sócios)`,
      competence
    );
    onToast(
      `Importado "${file.name}": ${addedRev.length} lançamento(s) no Revisor e ${addedDiv.length} na Aba Sócios.`,
      'success'
    );
  }

  async function handleSyncFiscalInvoices() {
    if (isLocked) return onToast('Competência travada. Reabra para sincronizar notas fiscais.', 'error');
    setSyncingNotas(true);
    try {
      const res = await syncFiscalDocuments(token, client.cnpj);
      setSyncNotasFeedback(res);
      setSyncedFiscalDocs(res.documents);

      if (res.documents.length > 0) {
        const fornAccount =
          client.chartOfAccounts.find((a) => a.includes('Fornecedores')) ||
          client.chartOfAccounts[0] ||
          '2.1.01.001 - Fornecedores Nacionais';
        const servAccount =
          client.chartOfAccounts.find((a) => a.includes('Serviços') || a.includes('Receita')) ||
          fornAccount;

        const existingKeys = new Set(
          client.revisorItems.map((r) => `${r.date}|${r.desc}|${r.amount.toFixed(2)}`)
        );

        const newItems: RevisorItem[] = [];
        for (const doc of res.documents) {
          const desc = `${doc.tipo} ${doc.numero} · ${doc.emitente}`;
          const amount = doc.tipo === 'NFS-e' ? doc.valor : -Math.abs(doc.valor);
          const dedupKey = `${doc.data}|${desc}|${amount.toFixed(2)}`;
          if (!existingKeys.has(dedupKey) && doc.valor > 0) {
            existingKeys.add(dedupKey);
            newItems.push({
              id: `xml-${doc.id}`,
              date: doc.data,
              desc,
              amount,
              account: doc.tipo === 'NFS-e' ? servAccount : fornAccount,
              confidence: `${doc.tipo} (SEFAZ/ADN)`,
              status: 'pending',
            });
          }
        }

        if (newItems.length > 0) {
          await onUpdateClient(
            { ...client, revisorItems: [...newItems, ...client.revisorItems] },
            `SINCRONIZACAO_XML_SEFAZ (${newItems.length} documentos)`,
            competence
          );
        }
        onToast(
          `${res.documents.length} documento(s) fiscal(is) sincronizado(s) e enviado(s) para conciliação!`,
          'success'
        );
      } else {
        onToast(res.message, res.ok ? 'info' : 'warning');
      }
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : 'Erro ao sincronizar notas fiscais.';
      onToast(msg, 'error');
    } finally {
      setSyncingNotas(false);
    }
  }

  async function handleImportBankExtract() {
    if (!dataInicio || !dataFim) {
      return onToast('Informe Data Início e Data Fim no formato AAAA-MM-DD.', 'warning');
    }
    if (dataInicio > dataFim) {
      return onToast('A Data Início não pode ser maior que a Data Fim.', 'warning');
    }
    setLoadingExtrato(true);
    setExtratoIsError(false);
    try {
      const res = await pullBankExtrato(token, {
        provedor: extractProvider,
        data_inicio: dataInicio,
        data_fim: dataFim,
      });
      setBankTransactions(res.transacoes || []);
      setExtratoFeedback(res.message);
      setExtratoIsError(!res.ok);
      if (res.transacoes.length > 0) {
        onToast(
          `${res.transacoes.length} lançamento(s) importado(s) de ${getExtractProviderLabel(extractProvider)}.`,
          'success'
        );
      } else {
        onToast(res.message || 'Nenhuma transação encontrada para o período informado.', res.ok ? 'info' : 'warning');
      }
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : 'Erro ao importar extrato bancário.';
      setExtratoFeedback(msg);
      setExtratoIsError(true);
      onToast(msg, 'error');
    } finally {
      setLoadingExtrato(false);
    }
  }

  async function handleConfirmMatch(tx: BankExtractTransaction, doc: FiscalDocumentSummary) {
    if (isLocked) return onToast('Competência travada. Reabra para confirmar conciliações.', 'error');

    setConfirmedMatchMap((prev) => ({ ...prev, [tx.id]: doc.id }));
    setBankTransactions((prev) =>
      prev.map((item) =>
        item.id === tx.id ? { ...item, conciliado: true, matchedFiscalId: doc.id } : item
      )
    );

    const fornAccount =
      client.chartOfAccounts.find((a) => a.includes('Fornecedores')) ||
      client.chartOfAccounts[0] ||
      '2.1.01.001 - Fornecedores Nacionais';
    const recAccount =
      client.chartOfAccounts.find((a) => a.includes('Receita') || a.includes('Serviços')) ||
      fornAccount;
    const providerLabel = getExtractProviderLabel(tx.provedor);

    let updatedExisting = false;
    const nextRevisor = client.revisorItems.map((item) => {
      if (item.id === doc.id || item.id === `xml-${doc.id}`) {
        updatedExisting = true;
        return {
          ...item,
          status: 'approved' as const,
          confidence: `Conciliado (${providerLabel} · ${doc.tipo})`,
        };
      }
      return item;
    });

    if (!updatedExisting) {
      nextRevisor.unshift({
        id: `match-${tx.id}-${doc.id}`,
        date: tx.data,
        desc: `${tx.descricao} ↔ ${doc.tipo} ${doc.numero} (${doc.emitente})`,
        amount: tx.valor,
        account: tx.valor >= 0 ? recAccount : fornAccount,
        confidence: `Conciliado (${providerLabel} · ${doc.tipo})`,
        status: 'approved',
      });
    }

    await onUpdateClient(
      { ...client, revisorItems: nextRevisor },
      `CONCILIACAO_AUTOMATICA (${providerLabel}: ${doc.tipo} ${doc.numero} = R$ ${Math.abs(tx.valor).toFixed(2)})`,
      competence
    );
    onToast(`Conciliação confirmada: ${doc.tipo} ${doc.numero} vinculada ao extrato!`, 'success');
  }

  async function handleConfirmAllMatches() {
    if (isLocked) return onToast('Competência travada. Reabra para confirmar conciliações.', 'error');

    const pendingPairs = bankTransactions
      .map((tx) => ({ tx, match: autoMatchResult.txMatches[tx.id] }))
      .filter((entry) => entry.match && !entry.match.confirmed);

    if (pendingPairs.length === 0) {
      return onToast('Não há novos matches automáticos pendentes.', 'info');
    }

    const nextConfirmedMap: Record<string, string> = { ...confirmedMatchMap };
    const matchedDocIds = new Map<string, { tx: BankExtractTransaction; doc: FiscalDocumentSummary }>();

    for (const { tx, match } of pendingPairs) {
      nextConfirmedMap[tx.id] = match.doc.id;
      matchedDocIds.set(match.doc.id, { tx, doc: match.doc });
    }

    setConfirmedMatchMap(nextConfirmedMap);
    setBankTransactions((prev) =>
      prev.map((tx) =>
        nextConfirmedMap[tx.id]
          ? { ...tx, conciliado: true, matchedFiscalId: nextConfirmedMap[tx.id] }
          : tx
      )
    );

    const fornAccount =
      client.chartOfAccounts.find((a) => a.includes('Fornecedores')) ||
      client.chartOfAccounts[0] ||
      '2.1.01.001 - Fornecedores Nacionais';
    const recAccount =
      client.chartOfAccounts.find((a) => a.includes('Receita') || a.includes('Serviços')) ||
      fornAccount;

    const handledDocIds = new Set<string>();
    const nextRevisor: RevisorItem[] = client.revisorItems.map((item) => {
      const normalizedDocId = item.id.startsWith('xml-') ? item.id.slice(4) : item.id;
      const found = matchedDocIds.get(item.id) || matchedDocIds.get(normalizedDocId);
      if (found) {
        handledDocIds.add(found.doc.id);
        return {
          ...item,
          status: 'approved',
          confidence: `Conciliado (${getExtractProviderLabel(found.tx.provedor)} · ${found.doc.tipo})`,
        };
      }
      return item;
    });

    for (const { tx, match } of pendingPairs) {
      if (handledDocIds.has(match.doc.id)) continue;
      nextRevisor.unshift({
        id: `match-${tx.id}-${match.doc.id}`,
        date: tx.data,
        desc: `${tx.descricao} ↔ ${match.doc.tipo} ${match.doc.numero} (${match.doc.emitente})`,
        amount: tx.valor,
        account: tx.valor >= 0 ? recAccount : fornAccount,
        confidence: `Conciliado (${getExtractProviderLabel(tx.provedor)} · ${match.doc.tipo})`,
        status: 'approved',
      });
    }

    await onUpdateClient(
      { ...client, revisorItems: nextRevisor },
      `CONCILIACAO_AUTOMATICA_LOTE (${pendingPairs.length} matches)`,
      competence
    );
    onToast(`${pendingPairs.length} conciliação(ões) automática(s) confirmada(s)!`, 'success');
  }

  async function handleExport(formatType: 'EXCEL_CSV' | 'ERP_TXT' | 'RELATORIO_PDF') {
    await onLogAction(`EXPORTACAO_${formatType}`, `${client.name} (${competence})`, competence);
    if (formatType === 'RELATORIO_PDF') {
      window.print();
      return;
    }
    const ext = formatType === 'ERP_TXT' ? 'txt' : 'csv';
    const lines = [
      'Empresa;Competencia;Data;Descricao;Valor;Conta_Destino;Status',
      ...client.revisorItems.map(
        (r) => `"${client.name}";"${competence}";"${r.date}";"${r.desc}";"${r.amount}";"${r.account}";"${r.status}"`
      ),
      ...client.divergences.map(
        (d) =>
          `"${client.name}";"${competence}";"${d.date}";"${d.desc}";"${d.amount}";"${
            d.target || 'Pendente Socio'
          }";"${d.status}"`
      ),
    ];
    const blob = new Blob([lines.join('\n')], { type: 'text/plain;charset=utf-8;' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `conciliacao_${client.cnpj.replace(/\D/g, '')}_${competence.replace('/', '-')}.${ext}`;
    link.click();
    onToast(`Arquivo .${ext.toUpperCase()} exportado!`, 'success');
  }

  async function handleCopyClientLink() {
    const pendingList = client.divergences
      .filter((d) => d.status !== 'resolved')
      .map((d) => `- ${d.date}: ${d.desc} (R$ ${Math.abs(d.amount).toFixed(2)})`)
      .join('\n');
    const text = `Olá! Seguem lançamentos pendentes de comprovação de ${client.name} (${competence}):\n${
      pendingList || 'Nenhuma pendência no momento.'
    }`;
    await navigator.clipboard?.writeText(text).catch(() => {});
    onToast('Resumo de pendências copiado para enviar ao cliente!', 'success');
  }

  return (
    <div className="max-w-6xl mx-auto space-y-6">
      {/* Header do Cliente */}
      <div className="bg-white p-5 rounded-xl border border-slate-200 flex flex-wrap items-center justify-between gap-4">
        <div>
          <button
            type="button"
            onClick={onBack}
            className="text-xs font-semibold brand-accent-text hover:underline inline-flex items-center gap-1 mb-1"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Voltar para Meus Clientes</span>
          </button>
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="text-xl font-bold text-slate-900">{client.name}</h1>
            <span
              className={`text-xs font-semibold ${isLocked ? 'text-rose-700' : 'text-emerald-700'}`}
            >
              {isLocked ? `Competência ${competence} Travada` : 'Competência Aberta'}
            </span>
          </div>
          <p className="text-xs text-slate-500 font-mono mt-0.5">
            {client.cnpj} · {client.regime}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 no-print">
          <select
            value={competence}
            onChange={(e) => {
              const nextComp = e.target.value;
              setCompetence(nextComp);
              const range = getCompetenceDateRange(nextComp);
              setDataInicio(range.start);
              setDataFim(range.end);
            }}
            className="px-3 py-2 rounded-lg border border-slate-300 text-xs font-semibold bg-slate-50"
          >
            <option value="12/2026">Competência: 12/2026</option>
            <option value="11/2026">Competência: 11/2026</option>
            <option value="10/2026">Competência: 10/2026</option>
            <option value="09/2026">Competência: 09/2026</option>
          </select>

          <button
            type="button"
            onClick={() => void handleToggleLock()}
            className={`px-3.5 py-2 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap ${
              isLocked
                ? 'bg-emerald-50 border border-emerald-200 text-emerald-800'
                : 'bg-amber-50 border border-amber-200 text-amber-900'
            }`}
          >
            {isLocked ? <Unlock className="w-3.5 h-3.5" /> : <Lock className="w-3.5 h-3.5" />}
            <span>{isLocked ? 'Reabrir Mês' : 'Encerrar Mês'}</span>
          </button>

          <button
            type="button"
            onClick={() => setSubtab('files')}
            className="px-3.5 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold whitespace-nowrap"
          >
            Importar / Exportar
          </button>

          <button
            type="button"
            onClick={() => void handleExport('ERP_TXT')}
            className="brand-btn-primary px-3.5 py-2 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Exportar ERP</span>
          </button>
        </div>
      </div>

      {/* Contingency Banner */}
      <div className="bg-slate-900 text-slate-100 px-4 py-3 rounded-xl flex flex-wrap items-center justify-between gap-3 text-xs no-print">
        <span>
          <strong>Salvamento Automático:</strong> alterações de contas, regras e sócios ficam gravadas no cofre isolado do escritório.
        </span>
        <button
          type="button"
          onClick={() => {
            setOfflineFallback((v) => !v);
            onToast(
              !offlineFallback
                ? 'Modo Manual ativado: classificação determinística local sem IA.'
                : 'Modo automático restaurado.',
              'info'
            );
          }}
          className="px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-xs font-semibold whitespace-nowrap"
        >
          {offlineFallback ? 'Restaurar Modo Automático' : 'Alternar para Modo Manual'}
        </button>
      </div>

      {/* Workspace Subtabs */}
      <div className="flex flex-wrap gap-2 border-b border-slate-200 text-xs no-print">
        <button
          type="button"
          onClick={() => setSubtab('revisor')}
          className={`px-4 py-2.5 border-b-2 transition whitespace-nowrap ${
            subtab === 'revisor'
              ? 'border-blue-600 text-blue-700 font-bold'
              : 'border-transparent text-slate-600 hover:text-slate-900 font-medium'
          }`}
        >
          1. Revisor Inteligente e Checklist
        </button>
        <button
          type="button"
          onClick={() => setSubtab('divergences')}
          className={`px-4 py-2.5 border-b-2 transition whitespace-nowrap ${
            subtab === 'divergences'
              ? 'border-rose-600 text-rose-700 font-bold'
              : 'border-transparent text-rose-600 hover:text-rose-800 font-semibold'
          }`}
        >
          2. Não Fechou / Sócios ({pendingDivCount})
        </button>
        <button
          type="button"
          onClick={() => setSubtab('files')}
          className={`px-4 py-2.5 border-b-2 transition whitespace-nowrap ${
            subtab === 'files'
              ? 'border-blue-600 text-blue-700 font-bold'
              : 'border-transparent text-slate-600 hover:text-slate-900 font-medium'
          }`}
        >
          3. Importar OFX / CSV / XML e Exportar
        </button>
        <button
          type="button"
          onClick={() => setSubtab('config')}
          className={`px-4 py-2.5 border-b-2 transition whitespace-nowrap ${
            subtab === 'config'
              ? 'border-blue-600 text-blue-700 font-bold'
              : 'border-transparent text-slate-600 hover:text-slate-900 font-medium'
          }`}
        >
          4. Certificado A1, Sócios e Plano de Contas
        </button>
      </div>

      {/* Subtab 1: Revisor & Conciliação Bancária */}
      {subtab === 'revisor' && (
        <div className="space-y-5">
          {/* Painel de Conciliação Bancária Automática (Extrato x SEFAZ) */}
          <div className="bg-white rounded-xl border border-slate-200 overflow-hidden no-print">
            <div className="p-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                  <ArrowLeftRight className="w-4 h-4 text-emerald-700" />
                  <span>Conciliação Bancária · Extrato × Notas Fiscais (NF-e e NFS-e)</span>
                </h2>
                <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
                  {bankTransactions.length} transação(ões) do extrato · {fiscalCandidates.length}{' '}
                  nota(s) fiscal(is) ·{' '}
                  <span className="font-semibold text-emerald-700">
                    {autoMatchResult.totalMatched} match(es) automático(s)
                  </span>
                </p>
              </div>
              {autoMatchResult.unconfirmedMatched > 0 && (
                <button
                  type="button"
                  onClick={() => void handleConfirmAllMatches()}
                  className="px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>
                    Confirmar Todos os Matches ({autoMatchResult.unconfirmedMatched})
                  </span>
                </button>
              )}
            </div>

            {/* Controles: Banco + Data Início + Data Fim + Importar Extrato + Sincronizar NF-e/NFS-e */}
            <div className="p-4 bg-slate-50/70 border-b border-slate-200 flex flex-wrap items-end gap-3 text-xs">
              <div className="min-w-[160px]">
                <label className="block font-semibold text-slate-700 mb-1">
                  Banco (Extrato API)
                </label>
                <select
                  value={extractProvider}
                  onChange={(e) => setExtractProvider(e.target.value as ExtractProvider)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white text-xs font-semibold"
                >
                  <option value="inter">Banco Inter (inter)</option>
                  <option value="asaas">Asaas (asaas)</option>
                  <option value="cora">Cora (cora)</option>
                </select>
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">Data Início</label>
                <input
                  type="date"
                  value={dataInicio}
                  onChange={(e) => setDataInicio(e.target.value)}
                  className="px-3 py-2 rounded-lg border border-slate-300 bg-white text-xs font-mono tabular-nums"
                />
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">Data Fim</label>
                <input
                  type="date"
                  value={dataFim}
                  onChange={(e) => setDataFim(e.target.value)}
                  className="px-3 py-2 rounded-lg border border-slate-300 bg-white text-xs font-mono tabular-nums"
                />
              </div>

              <button
                type="button"
                onClick={() => void handleImportBankExtract()}
                disabled={loadingExtrato}
                className="brand-btn-primary px-4 py-2 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-60"
              >
                <Landmark className={`w-3.5 h-3.5 ${loadingExtrato ? 'animate-pulse' : ''}`} />
                <span>
                  {loadingExtrato ? 'Importando Extrato...' : 'Importar Extrato Bancário'}
                </span>
              </button>

              <button
                type="button"
                onClick={() => void handleSyncFiscalInvoices()}
                disabled={syncingNotas}
                className="px-4 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-60"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${syncingNotas ? 'animate-spin' : ''}`} />
                <span>
                  {syncingNotas
                    ? 'Sincronizando Notas...'
                    : 'Sincronizar Notas Fiscais (NF-e e NFS-e)'}
                </span>
              </button>
            </div>

            {extratoFeedback && (
              <div
                className={`px-4 py-2.5 border-b text-xs font-medium ${
                  extratoIsError
                    ? 'bg-rose-50 border-rose-200 text-rose-800'
                    : 'bg-slate-50 border-slate-200 text-slate-700 font-mono text-[11px]'
                }`}
              >
                {extratoFeedback}
              </div>
            )}

            {/* Coluna Extrato Bancário x Coluna Notas Fiscais */}
            <div className="p-4 grid grid-cols-1 lg:grid-cols-2 gap-4">
              {/* Coluna Esquerda: Extrato Bancário */}
              <div className="border border-slate-200 rounded-xl overflow-hidden flex flex-col">
                <div className="px-3.5 py-2.5 bg-slate-100 border-b border-slate-200 flex items-center justify-between text-xs">
                  <span className="font-bold text-slate-900">
                    Extrato Bancário ({getExtractProviderLabel(extractProvider)})
                  </span>
                  <span className="font-mono text-[11px] text-slate-600 tabular-nums">
                    {dataInicio} → {dataFim}
                  </span>
                </div>
                <div className="divide-y divide-slate-100 max-h-80 overflow-y-auto bg-white">
                  {bankTransactions.length === 0 ? (
                    <div className="p-6 text-center text-xs text-slate-500">
                      Selecione o banco, informe Data Início e Data Fim e clique em{' '}
                      <strong>Importar Extrato Bancário</strong>.
                    </div>
                  ) : (
                    bankTransactions.map((tx) => {
                      const match = autoMatchResult.txMatches[tx.id];
                      const isMatched = Boolean(match);
                      const isConfirmed = Boolean(match?.confirmed || tx.conciliado);
                      return (
                        <div
                          key={tx.id}
                          className={`p-3 text-xs transition ${
                            isMatched
                              ? 'bg-emerald-50 border-l-4 border-l-emerald-500'
                              : 'bg-white'
                          }`}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <p className="font-semibold text-slate-900 truncate">
                                {tx.descricao}
                              </p>
                              <p className="text-[11px] font-mono text-slate-600 tabular-nums mt-0.5">
                                {tx.data} · {tx.provedor.toUpperCase()}
                                {tx.tipo ? ` · ${tx.tipo}` : ''}
                              </p>
                            </div>
                            <span
                              className={`font-mono tabular-nums font-bold whitespace-nowrap ${
                                tx.valor < 0 ? 'text-rose-700' : 'text-emerald-800'
                              }`}
                            >
                              {tx.valor < 0 ? '-' : ''}R${' '}
                              {Math.abs(tx.valor).toLocaleString('pt-BR', {
                                minimumFractionDigits: 2,
                              })}
                            </span>
                          </div>

                          {match && (
                            <div className="mt-2 pt-2 border-t border-emerald-200 flex flex-wrap items-center justify-between gap-2">
                              <span className="text-[11px] font-semibold text-emerald-900">
                                Match: {match.doc.tipo} {match.doc.numero} · {match.doc.emitente} (
                                {match.dayDiff === 0
                                  ? 'mesmo dia'
                                  : `±${match.dayDiff} dia(s)`}
                                )
                              </span>
                              {isConfirmed ? (
                                <span className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-800">
                                  <Check className="w-3.5 h-3.5" />
                                  <span>Conciliado</span>
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => void handleConfirmMatch(tx, match.doc)}
                                  className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-semibold inline-flex items-center gap-1 whitespace-nowrap"
                                >
                                  <Check className="w-3 h-3" />
                                  <span>Confirmar Conciliação</span>
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              </div>

              {/* Coluna Direita: Notas Fiscais SEFAZ */}
              <div className="border border-slate-200 rounded-xl overflow-hidden flex flex-col">
                <div className="px-3.5 py-2.5 bg-slate-100 border-b border-slate-200 flex items-center justify-between text-xs">
                  <span className="font-bold text-slate-900">
                    Notas Fiscais SEFAZ (NF-e e NFS-e)
                  </span>
                  <span className="font-mono text-[11px] text-slate-600 tabular-nums">
                    {fiscalCandidates.length} documento(s)
                  </span>
                </div>
                <div className="divide-y divide-slate-100 max-h-80 overflow-y-auto bg-white">
                  {fiscalCandidates.length === 0 ? (
                    <div className="p-6 text-center text-xs text-slate-500">
                      Clique em <strong>Sincronizar Notas Fiscais (NF-e e NFS-e)</strong> para
                      comparar com o extrato bancário.
                    </div>
                  ) : (
                    fiscalCandidates.map((doc) => {
                      const match = autoMatchResult.docMatches[doc.id];
                      const isMatched = Boolean(match);
                      const isConfirmed = Boolean(match?.confirmed);
                      return (
                        <div
                          key={doc.id}
                          className={`p-3 text-xs transition ${
                            isMatched
                              ? 'bg-emerald-50 border-l-4 border-l-emerald-500'
                              : 'bg-white'
                          }`}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <p className="font-semibold text-slate-900 truncate">
                                <span className="font-mono text-blue-700 mr-1.5">
                                  {doc.tipo} {doc.numero}
                                </span>
                                {doc.emitente}
                              </p>
                              <p className="text-[11px] font-mono text-slate-600 tabular-nums mt-0.5">
                                {doc.data} · {doc.origem}
                              </p>
                            </div>
                            <span className="font-mono tabular-nums font-bold text-slate-900 whitespace-nowrap">
                              R$ {doc.valor.toLocaleString('pt-BR', { minimumFractionDigits: 2 })}
                            </span>
                          </div>

                          {match && (
                            <div className="mt-2 pt-2 border-t border-emerald-200 flex flex-wrap items-center justify-between gap-2">
                              <span className="text-[11px] font-semibold text-emerald-900 truncate max-w-[260px]">
                                Extrato: {match.tx.descricao} (
                                {match.dayDiff === 0
                                  ? 'mesmo dia'
                                  : `±${match.dayDiff} dia(s)`}
                                )
                              </span>
                              {isConfirmed ? (
                                <span className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-800">
                                  <Check className="w-3.5 h-3.5" />
                                  <span>Conciliado</span>
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => void handleConfirmMatch(match.tx, doc)}
                                  className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-semibold inline-flex items-center gap-1 whitespace-nowrap"
                                >
                                  <Check className="w-3 h-3" />
                                  <span>Confirmar Conciliação</span>
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            </div>
          </div>

          <form
            onSubmit={handleAddManualItem}
            className="bg-white p-4 rounded-xl border border-slate-200 flex flex-wrap items-center gap-2.5 no-print"
          >
            <input
              type="text"
              value={manualDate}
              onChange={(e) => setManualDate(e.target.value)}
              className="w-28 px-3 py-2 rounded-lg border border-slate-300 text-xs font-mono"
              placeholder="DD/MM/AAAA"
            />
            <input
              type="text"
              value={manualDesc}
              onChange={(e) => setManualDesc(e.target.value)}
              placeholder="Histórico / Descrição manual..."
              className="flex-1 min-w-[200px] px-3 py-2 rounded-lg border border-slate-300 text-xs"
            />
            <input
              type="number"
              step="0.01"
              value={manualAmount}
              onChange={(e) => setManualAmount(e.target.value)}
              placeholder="Valor (R$)"
              className="w-32 px-3 py-2 rounded-lg border border-slate-300 text-xs font-mono"
            />
            <select
              value={manualAccount}
              onChange={(e) => setManualAccount(e.target.value)}
              className="px-3 py-2 rounded-lg border border-slate-300 text-xs font-mono max-w-xs"
            >
              {client.chartOfAccounts.map((acc) => (
                <option key={acc} value={acc}>
                  {acc}
                </option>
              ))}
            </select>
            <button
              type="submit"
              className="brand-btn-primary px-4 py-2 rounded-lg text-xs font-semibold inline-flex items-center gap-1 whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Lançar Manual</span>
            </button>
          </form>

          <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
            <div className="p-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-bold text-slate-900">
                  Revisor Contábil · Sugestões, Correção Manual e Memória De/Para
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  {rulesCount} {rulesCount === 1 ? 'regra memorizada' : 'regras memorizadas'} neste cliente
                </p>
              </div>
              <div className="flex flex-wrap gap-2 no-print">
                <button
                  type="button"
                  onClick={() => void handleSyncFiscalInvoices()}
                  disabled={syncingNotas}
                  className="px-3.5 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-60"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${syncingNotas ? 'animate-spin' : ''}`} />
                  <span>
                    {syncingNotas
                      ? 'Sincronizando NF-e / NFS-e...'
                      : 'Sincronizar Notas Fiscais (NF-e e NFS-e)'}
                  </span>
                </button>
                {!offlineFallback && (
                  <button
                    type="button"
                    onClick={() => void handleRunClassification()}
                    disabled={classifying}
                    className="px-3 py-1.5 rounded-lg border border-slate-300 hover:bg-slate-50 text-slate-800 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>{classifying ? 'Classificando...' : 'Reclassificar Pendentes'}</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void handleApproveAll()}
                  className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold whitespace-nowrap"
                >
                  Aprovar Todos
                </button>
              </div>
            </div>

            {syncNotasFeedback && (
              <div className="p-4 border-b border-slate-200 bg-slate-50/70 space-y-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-bold text-slate-900">
                    Retorno SEFAZ / Portal Nacional NFS-e ({syncedFiscalDocs.length} XML extraído(s))
                  </span>
                  <span className="text-[11px] font-mono text-slate-600">
                    NF-e: {syncNotasFeedback.nfeStatus.message} · NFS-e: {syncNotasFeedback.nfseStatus.message}
                  </span>
                </div>
                {syncedFiscalDocs.length > 0 && (
                  <div className="overflow-x-auto bg-white rounded-lg border border-slate-200">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold">
                          <th className="px-3 py-2">Tipo</th>
                          <th className="px-3 py-2">Número</th>
                          <th className="px-3 py-2">Data</th>
                          <th className="px-3 py-2">Emitente</th>
                          <th className="px-3 py-2 text-right">Valor</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {syncedFiscalDocs.map((doc) => (
                          <tr key={doc.id}>
                            <td className="px-3 py-2 font-mono font-semibold text-blue-700">
                              {doc.tipo}
                            </td>
                            <td className="px-3 py-2 font-mono tabular-nums text-slate-900">
                              {doc.numero}
                            </td>
                            <td className="px-3 py-2 font-mono tabular-nums text-slate-600">
                              {doc.data}
                            </td>
                            <td className="px-3 py-2 font-medium text-slate-900">{doc.emitente}</td>
                            <td className="px-3 py-2 text-right font-mono tabular-nums font-semibold text-slate-900">
                              R$ {doc.valor.toLocaleString('pt-BR', { minimumFractionDigits: 2 })}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold">
                    <th className="px-4 py-3">Data</th>
                    <th className="px-4 py-3">Histórico Bancário</th>
                    <th className="px-4 py-3 text-right">Valor</th>
                    <th className="px-4 py-3">Conta Contábil</th>
                    <th className="px-4 py-3">Situação</th>
                    <th className="px-4 py-3 text-right no-print">Ações</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {client.revisorItems.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-4 py-8 text-center text-slate-500">
                        Nenhum lançamento cadastrado. Importe um extrato OFX/CSV ou adicione manualmente acima.
                      </td>
                    </tr>
                  ) : (
                    client.revisorItems.map((item) => (
                      <tr
                        key={item.id}
                        className={item.status === 'approved' ? 'bg-emerald-50/40' : 'bg-white'}
                      >
                        <td className="px-4 py-3 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                          {item.date}
                        </td>
                        <td className="px-4 py-3">
                          <p className="font-semibold text-slate-900">{item.desc}</p>
                          {item.feeAmount && (
                            <p className="text-[11px] text-amber-700 font-mono mt-0.5">
                              Taxa estimada: R$ {item.feeAmount.toFixed(2)}
                            </p>
                          )}
                        </td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums font-semibold text-slate-800 whitespace-nowrap">
                          {item.amount < 0 ? '-' : ''}R${' '}
                          {Math.abs(item.amount).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}
                        </td>
                        <td className="px-4 py-3">
                          <select
                            value={item.account}
                            onChange={(e) => void handleUpdateRevisorAccount(item.id, e.target.value)}
                            className="px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs font-mono bg-white max-w-xs"
                          >
                            {client.chartOfAccounts.map((acc) => (
                              <option key={acc} value={acc}>
                                {acc}
                              </option>
                            ))}
                          </select>
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          <span
                            className={`font-semibold ${
                              item.status === 'approved' ? 'text-emerald-700' : 'text-blue-700'
                            }`}
                          >
                            {item.status === 'approved'
                              ? 'Aprovado'
                              : offlineFallback
                              ? 'Manual / Offline'
                              : item.confidence}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-right whitespace-nowrap no-print">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => void handleMemorizeRule(item)}
                              className="px-2.5 py-1 rounded-lg border border-slate-300 hover:bg-slate-100 text-slate-700 font-medium"
                            >
                              Memorizar
                            </button>
                            <button
                              type="button"
                              onClick={() => handleOpenSplitFeeModal(item)}
                              className="px-2.5 py-1 rounded-lg bg-amber-100 hover:bg-amber-200 text-amber-900 font-medium"
                            >
                              Desmembrar Taxa
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleApproveItem(item)}
                              className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold"
                            >
                              Aprovar
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Subtab 2: Divergências & Sócios */}
      {subtab === 'divergences' && (
        <div className="space-y-4">
          <div className="bg-rose-50 border border-rose-200 p-4 rounded-xl flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="text-sm font-bold text-rose-900">
                Fila de Divergências, Gastos Pessoais e Saques sem NF
              </h2>
              <p className="text-xs text-rose-700 mt-0.5">
                Reclassifique individualmente ou em lote para Adiantamento a Sócio ou Pró-Labore.
              </p>
            </div>
            <button
              type="button"
              onClick={() => void handleCopyClientLink()}
              className="px-3.5 py-2 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold whitespace-nowrap"
            >
              Copiar Resumo p/ Cliente
            </button>
          </div>

          <div className="bg-white p-3.5 rounded-xl border border-slate-200 flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={
                  client.divergences.length > 0 && selectedDivIds.length === client.divergences.length
                }
                onChange={(e) =>
                  setSelectedDivIds(e.target.checked ? client.divergences.map((d) => d.id) : [])
                }
                className="w-4 h-4 rounded border-slate-300"
              />
              <span className="font-semibold text-slate-700 tabular-nums">
                {selectedDivIds.length} selecionado(s)
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <select
                value={batchPartner}
                onChange={(e) => setBatchPartner(e.target.value)}
                className="px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-medium"
              >
                {client.partners.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => void handleBatchReclassify('Adiantamento a Sócio')}
                className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white font-semibold whitespace-nowrap"
              >
                Enviar p/ Adiantamento
              </button>
              <button
                type="button"
                onClick={() => void handleBatchReclassify('Pró-Labore')}
                className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-900 text-white font-semibold whitespace-nowrap"
              >
                Converter p/ Pró-Labore
              </button>
            </div>
          </div>

          <div className="bg-white rounded-xl border border-slate-200 overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold">
                  <th className="px-3 py-3 w-10">Sel.</th>
                  <th className="px-4 py-3">Data</th>
                  <th className="px-4 py-3">Descrição / Motivo</th>
                  <th className="px-4 py-3 text-right">Valor</th>
                  <th className="px-4 py-3">Alerta Fiscal</th>
                  <th className="px-4 py-3 text-right">Reclassificar</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {client.divergences.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-8 text-center text-slate-500">
                      Nenhuma divergência pendente neste cliente.
                    </td>
                  </tr>
                ) : (
                  client.divergences.map((item) => {
                    const resolved = item.status === 'resolved';
                    return (
                      <tr key={item.id} className={resolved ? 'bg-emerald-50/40' : 'bg-white'}>
                        <td className="px-3 py-3">
                          <input
                            type="checkbox"
                            checked={selectedDivIds.includes(item.id)}
                            onChange={(e) =>
                              setSelectedDivIds((prev) =>
                                e.target.checked
                                  ? [...prev, item.id]
                                  : prev.filter((id) => id !== item.id)
                              )
                            }
                            className="w-4 h-4 rounded border-slate-300"
                          />
                        </td>
                        <td className="px-4 py-3 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                          {item.date}
                        </td>
                        <td className="px-4 py-3">
                          <p className="font-semibold text-slate-900">{item.desc}</p>
                          <p className="text-[11px] text-rose-700 mt-0.5">{item.reason}</p>
                        </td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums font-bold text-rose-700 whitespace-nowrap">
                          R$ {Math.abs(item.amount).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}
                        </td>
                        <td className="px-4 py-3 text-amber-800 font-medium">{item.risk}</td>
                        <td className="px-4 py-3 text-right whitespace-nowrap">
                          {resolved ? (
                            <span className="inline-flex items-center gap-1 text-emerald-700 font-bold">
                              <Check className="w-3.5 h-3.5" />
                              <span>{item.target}</span>
                            </span>
                          ) : (
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() =>
                                  void handleReclassifyDivergence(item.id, 'Adiantamento a Sócio')
                                }
                                className="px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white font-semibold"
                              >
                                Adiantamento Sócio
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleReclassifyDivergence(item.id, 'Pró-Labore')}
                                className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-900 text-white font-semibold"
                              >
                                Pró-Labore
                              </button>
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Subtab 3: Arquivos reais */}
      {subtab === 'files' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="bg-white p-6 rounded-xl border border-slate-200 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
                <Upload className="w-4 h-4 text-slate-700" />
                <span>Importação Real de Extratos e Notas Fiscais</span>
              </h2>
              <button
                type="button"
                onClick={() => void handleSyncFiscalInvoices()}
                disabled={syncingNotas}
                className="px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-60"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${syncingNotas ? 'animate-spin' : ''}`} />
                <span>
                  {syncingNotas ? 'Sincronizando...' : 'Sincronizar Notas Fiscais (NF-e e NFS-e)'}
                </span>
              </button>
            </div>
            <p className="text-xs text-slate-500">
              Suba arquivos reais do banco (.OFX ou .CSV com Data;Histórico;Valor), XML de NF-e/NFS-e ou sincronize direto da SEFAZ para alimentar o Revisor.
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
              <label className="cursor-pointer p-4 rounded-xl border border-dashed border-slate-300 hover:border-blue-600 bg-slate-50 text-center transition">
                <span className="font-bold text-slate-800 block">Extrato OFX</span>
                <span className="text-[11px] text-slate-500 block mt-1">Leitura real OFX</span>
                <input
                  type="file"
                  accept=".ofx"
                  className="hidden"
                  onChange={(e) => {
                    void handleFileImport(e.target.files?.[0], 'ofx');
                    e.target.value = '';
                  }}
                />
              </label>

              <label className="cursor-pointer p-4 rounded-xl border border-dashed border-slate-300 hover:border-emerald-600 bg-slate-50 text-center transition">
                <span className="font-bold text-slate-800 block">Planilha CSV</span>
                <span className="text-[11px] text-slate-500 block mt-1">Data;Desc;Valor</span>
                <input
                  type="file"
                  accept=".csv,.txt"
                  className="hidden"
                  onChange={(e) => {
                    void handleFileImport(e.target.files?.[0], 'csv');
                    e.target.value = '';
                  }}
                />
              </label>

              <label className="cursor-pointer p-4 rounded-xl border border-dashed border-slate-300 hover:border-amber-600 bg-slate-50 text-center transition">
                <span className="font-bold text-slate-800 block">NF-e XML</span>
                <span className="text-[11px] text-slate-500 block mt-1">Parser XML Fiscal</span>
                <input
                  type="file"
                  accept=".xml"
                  className="hidden"
                  onChange={(e) => {
                    void handleFileImport(e.target.files?.[0], 'xml');
                    e.target.value = '';
                  }}
                />
              </label>
            </div>

            {syncNotasFeedback && (
              <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200 space-y-2 text-xs">
                <p className="font-bold text-slate-900">
                  Sincronização NF-e / NFS-e ({syncedFiscalDocs.length} documento(s))
                </p>
                <p className="text-[11px] font-mono text-slate-600">
                  NF-e: {syncNotasFeedback.nfeStatus.message} · NFS-e: {syncNotasFeedback.nfseStatus.message}
                </p>
                {syncedFiscalDocs.length > 0 && (
                  <ul className="divide-y divide-slate-200 border border-slate-200 rounded-md bg-white max-h-48 overflow-y-auto">
                    {syncedFiscalDocs.map((doc) => (
                      <li key={doc.id} className="px-3 py-2 flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <span className="font-mono font-semibold text-blue-700 mr-1.5">
                            {doc.tipo} {doc.numero}
                          </span>
                          <span className="text-slate-800 truncate">{doc.emitente}</span>
                          <span className="block text-[11px] font-mono text-slate-500">{doc.data}</span>
                        </div>
                        <span className="font-mono tabular-nums font-semibold text-slate-900 whitespace-nowrap">
                          R$ {doc.valor.toLocaleString('pt-BR', { minimumFractionDigits: 2 })}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>

          <div className="bg-white p-6 rounded-xl border border-slate-200 space-y-4">
            <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
              <Download className="w-4 h-4 text-slate-700" />
              <span>Exportação Contábil e Relatórios</span>
            </h2>
            <div className="space-y-2.5 text-xs">
              <div className="p-3.5 rounded-lg border border-slate-200 flex items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <FileSpreadsheet className="w-4 h-4 text-emerald-700" />
                  <span className="font-semibold text-slate-900">Planilha Conciliada (.CSV / Excel)</span>
                </div>
                <button
                  type="button"
                  onClick={() => void handleExport('EXCEL_CSV')}
                  className="px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold whitespace-nowrap"
                >
                  Baixar CSV
                </button>
              </div>
              <div className="p-3.5 rounded-lg border border-slate-200 flex items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <FileText className="w-4 h-4 text-rose-700" />
                  <span className="font-semibold text-slate-900">Relatório Gerencial (Imprimir / PDF)</span>
                </div>
                <button
                  type="button"
                  onClick={() => void handleExport('RELATORIO_PDF')}
                  className="px-3.5 py-2 rounded-lg bg-rose-600 hover:bg-rose-700 text-white font-semibold whitespace-nowrap"
                >
                  Gerar PDF
                </button>
              </div>
              <div className="p-3.5 rounded-lg border border-slate-200 flex items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <FileText className="w-4 h-4 text-blue-700" />
                  <span className="font-semibold text-slate-900">Arquivo ERP Contábil (.TXT)</span>
                </div>
                <button
                  type="button"
                  onClick={() => void handleExport('ERP_TXT')}
                  className="brand-btn-primary px-3.5 py-2 rounded-lg font-semibold whitespace-nowrap"
                >
                  Baixar TXT
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Subtab 4: Config */}
      {subtab === 'config' && (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
          <div className="bg-white p-5 rounded-xl border border-slate-200 space-y-3">
            <h3 className="text-sm font-bold text-slate-900">Certificado Digital A1 (.pfx)</h3>
            <p className="text-xs text-slate-600">Status: {client.certStatus}</p>
            <label className="block cursor-pointer p-3 rounded-lg border border-dashed border-slate-300 hover:border-blue-600 text-center text-xs font-semibold text-slate-700 bg-slate-50">
              Anexar Arquivo .PFX / .P12
              <input
                type="file"
                accept=".pfx,.p12"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) {
                    void onUpdateClient(
                      { ...client, certStatus: `A1 Carregado: ${f.name}` },
                      `CERTIFICADO_A1_ANEXADO: ${f.name}`,
                      competence
                    );
                    onToast(`Certificado "${f.name}" vinculado ao cliente.`, 'success');
                  }
                }}
              />
            </label>
          </div>

          <div className="bg-white p-5 rounded-xl border border-slate-200 space-y-3">
            <h3 className="text-sm font-bold text-slate-900">Sócios da Empresa</h3>
            <div className="space-y-1.5 text-xs">
              {client.partners.map((p, idx) => (
                <div
                  key={`${p}-${idx}`}
                  className="px-3 py-1.5 rounded-lg bg-slate-50 border border-slate-200 font-medium text-slate-800 flex items-center justify-between gap-2"
                >
                  <span className="truncate">{p}</span>
                  {client.partners.length > 1 && (
                    <button
                      type="button"
                      onClick={() =>
                        void onUpdateClient(
                          { ...client, partners: client.partners.filter((_, i) => i !== idx) },
                          `SOCIO_REMOVIDO: ${p}`,
                          competence
                        )
                      }
                      className="text-rose-600 hover:underline text-[11px]"
                    >
                      Remover
                    </button>
                  )}
                </div>
              ))}
            </div>
            <div className="flex gap-2">
              <input
                type="text"
                value={newPartner}
                onChange={(e) => setNewPartner(e.target.value)}
                placeholder="Nome do sócio..."
                className="flex-1 px-3 py-2 rounded-lg border border-slate-300 text-xs"
              />
              <button
                type="button"
                onClick={() => {
                  if (!newPartner.trim()) return;
                  void onUpdateClient(
                    { ...client, partners: [...client.partners, newPartner.trim()] },
                    `SOCIO_ADICIONADO: ${newPartner.trim()}`,
                    competence
                  );
                  setNewPartner('');
                }}
                className="px-3 py-2 rounded-lg bg-emerald-600 text-white text-xs font-semibold"
              >
                +
              </button>
            </div>
          </div>

          <div className="bg-white p-5 rounded-xl border border-slate-200 space-y-3">
            <h3 className="text-sm font-bold text-slate-900">Plano de Contas</h3>
            <ul className="space-y-1 text-[11px] font-mono text-slate-700 max-h-36 overflow-y-auto bg-slate-50 p-2.5 rounded-lg border border-slate-200">
              {client.chartOfAccounts.map((acc) => (
                <li key={acc}>· {acc}</li>
              ))}
            </ul>
            <div className="flex gap-2">
              <input
                type="text"
                value={newAccount}
                onChange={(e) => setNewAccount(e.target.value)}
                placeholder="Ex: 3.1.08.001 - Aluguel"
                className="flex-1 px-3 py-2 rounded-lg border border-slate-300 text-xs font-mono"
              />
              <button
                type="button"
                onClick={() => {
                  if (!newAccount.trim()) return;
                  void onUpdateClient(
                    { ...client, chartOfAccounts: [...client.chartOfAccounts, newAccount.trim()] },
                    `CONTA_ADICIONADA: ${newAccount.trim()}`,
                    competence
                  );
                  setNewAccount('');
                }}
                className="px-3 py-2 rounded-lg bg-slate-900 text-white text-xs font-semibold"
              >
                +
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Modal: Desmembrar Taxa (%) */}
      {splitFeeItem && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/50 flex items-center justify-center p-4 no-print"
          onClick={() => {
            if (!splittingFee) setSplitFeeItem(null);
          }}
        >
          <div
            className="bg-white w-full max-w-md rounded-xl border border-slate-200 shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 border-b border-slate-200 flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h3 className="text-sm font-bold text-slate-900">
                  Desmembrar Taxa Bancária / Maquininha
                </h3>
                <p className="text-xs text-slate-500 truncate mt-0.5">
                  {splitFeeItem.date} · {splitFeeItem.desc}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSplitFeeItem(null)}
                disabled={splittingFee}
                className="p-1 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100"
                aria-label="Fechar janela"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={(e) => void handleConfirmSplitFee(e)} className="p-5 space-y-4 text-xs">
              <div>
                <label className="block font-semibold text-slate-700 mb-1.5">
                  Porcentagem da Taxa (%)
                </label>
                <div className="relative">
                  <input
                    type="number"
                    step="0.01"
                    min="0.01"
                    max="99.99"
                    autoFocus
                    required
                    value={splitFeeRateInput}
                    onChange={(e) => setSplitFeeRateInput(e.target.value)}
                    placeholder="2.5"
                    className="w-full px-3.5 py-2.5 pr-9 rounded-lg border border-slate-300 font-mono text-sm font-semibold tabular-nums text-slate-900 focus:outline-none focus:ring-2 focus:ring-amber-500"
                  />
                  <span className="absolute right-3.5 top-1/2 -translate-y-1/2 font-mono font-bold text-slate-500">
                    %
                  </span>
                </div>
                <p className="text-[11px] text-slate-500 mt-1">
                  Informe a taxa (%) cobrada pelo banco, adquirente ou maquininha do cliente.
                </p>
              </div>

              <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-2.5">
                <div className="flex items-center justify-between gap-2 text-slate-600">
                  <span>Valor Líquido (Extrato)</span>
                  <span className="font-mono tabular-nums font-semibold text-slate-900">
                    R${' '}
                    {splitFeeCalculation.netAmount.toLocaleString('pt-BR', {
                      minimumFractionDigits: 2,
                    })}
                  </span>
                </div>

                <div className="flex items-center justify-between gap-2 text-amber-800">
                  <span>
                    Valor da Taxa (
                    {splitFeeCalculation.valid
                      ? `${splitFeeCalculation.rate.toString().replace('.', ',')}%`
                      : '0%'}
                    )
                  </span>
                  <span className="font-mono tabular-nums font-bold">
                    - R${' '}
                    {splitFeeCalculation.feeAmount.toLocaleString('pt-BR', {
                      minimumFractionDigits: 2,
                    })}
                  </span>
                </div>

                <div className="pt-2 border-t border-slate-200 flex items-center justify-between gap-2 text-emerald-800">
                  <span className="font-bold">Valor Bruto Total</span>
                  <span className="font-mono tabular-nums text-sm font-extrabold">
                    R${' '}
                    {splitFeeCalculation.grossAmount.toLocaleString('pt-BR', {
                      minimumFractionDigits: 2,
                    })}
                  </span>
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setSplitFeeItem(null)}
                  disabled={splittingFee}
                  className="px-4 py-2 rounded-lg border border-slate-300 hover:bg-slate-50 text-slate-700 font-semibold whitespace-nowrap"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={!splitFeeCalculation.valid || splittingFee}
                  className="px-4 py-2 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-semibold whitespace-nowrap disabled:opacity-50"
                >
                  {splittingFee ? 'Desmembrando...' : 'Confirmar Desmembramento'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
