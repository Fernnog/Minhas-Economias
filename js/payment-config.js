/**
 * js/payment-config.js
 * Centralização de Configurações de Meios de Pagamento.
 * Atribuição explícita a window para garantir acesso global
 * via window.PAYMENT_CONFIG e window.PAYMENT_CYCLE de qualquer script.
 */

// Utilitário global de segurança contra XSS para qualquer conteúdo dinâmico em innerHTML
window.escapeHtml = function (str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
};

window.DEFAULT_PAYMENT_METHOD = 'cartao2';
window.DEFAULT_CYCLE_START_DAY = 16; // Melhor dia de compra / início prático do ciclo (dia >= 16 vira fatura)
window.DEFAULT_CARD_CUTOFF_DAY = 15; // Último dia do ciclo atual (corte)

// Ciclo otimizado: CEF -> Passaí (apenas 1 clique de distância) -> Débito -> Sem método
window.PAYMENT_CYCLE = ['cartao2', 'cartao1', 'debito', ''];

window.PAYMENT_CONFIG = {
    '': {
        value: '',
        label: 'Sem método',
        title: 'Sem método',
        clsToggle:  'chip-state-blank',
        clsExtract: '',                   // Sem chip no extrato para lançamentos sem método
        color: 'var(--text-light)',
        defaultDueDay: null,
        svg: `<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <circle cx="12" cy="12" r="9" stroke-dasharray="3 3"></circle>
                <line x1="12" y1="8" x2="12" y2="16"></line>
                <line x1="8" y1="12" x2="16" y2="12"></line>
              </svg>`
    },
    'debito': {
        value: 'debito',
        label: 'Débito',
        title: 'Débito',
        clsToggle:  'chip-state-debito',
        clsExtract: 'chip-debito',
        color: '#2563EB',
        defaultDueDay: null,
        suggestToday: true,
        svg: `<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
                <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"></polygon>
              </svg>`
    },
    'cartao1': {
        value: 'cartao1', // MANTIDO: Garante que os lançamentos antigos continuem funcionando
        label: 'Passaí',  // NOVO NOME DE EXIBIÇÃO
        title: 'Cartão Passaí',
        clsToggle:  'chip-state-cartao1',
        clsExtract: 'chip-cartao1',
        color: '#059669', // Verde (você pode alterar para a cor da marca se desejar)
        defaultDueDay: 24, // Vencimento fixo Passaí
        defaultCycleStartDay: 16, // Início padrão do ciclo Passaí
        svg: `<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
                <rect x="1" y="4" width="22" height="16" rx="2"></rect>
                <line x1="1" y1="10" x2="23" y2="10"></line>
                <line x1="6" y1="15" x2="9" y2="15"></line>
              </svg>`
    },
    'cartao2': {
        value: 'cartao2', // MANTIDO: Garante compatibilidade retroativa
        label: 'CEF',     // NOVO NOME DE EXIBIÇÃO
        title: 'Cartão CEF',
        clsToggle:  'chip-state-cartao2',
        clsExtract: 'chip-cartao2',
        color: '#7C3AED', // Roxo (você pode alterar para o azul da Caixa, ex: '#005CA9')
        defaultDueDay: 25, // Vencimento fixo CEF
        defaultCycleStartDay: 16, // Início padrão do ciclo CEF
        svg: `<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
                <rect x="1" y="4" width="22" height="16" rx="2"></rect>
                <line x1="1" y1="10" x2="23" y2="10"></line>
                <line x1="6" y1="15" x2="12" y2="15"></line>
              </svg>`
    }
};

/**
 * Formata uma Date como string ISO local YYYY-MM-DD (imune a salto UTC após 21h BRT).
 */
window.getLocalIsoDate = function (date = new Date()) {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
};

/**
 * Lê o dia de início do ciclo configurado pelo usuário no Projetor (padrão: 16).
 */
window.getConfiguredCycleStartDay = function () {
    try {
        const raw = localStorage.getItem('fin_projector_config');
        if (!raw) return window.DEFAULT_CYCLE_START_DAY;
        const parsed = JSON.parse(raw);
        const day = parseInt(parsed?.cycleDay, 10);
        // Se o usuário nunca alterou o default antigo (1 sem categorias), assume 16
        if (day === 1 && (!Array.isArray(parsed?.categories) || parsed.categories.length === 0)) {
            return window.DEFAULT_CYCLE_START_DAY;
        }
        if (day >= 1 && day <= 28) return day;
    } catch { /* fallback seguro */ }
    return window.DEFAULT_CYCLE_START_DAY;
};

/**
 * Determina qual mês de fatura/orçamento (year, month 0-indexed) corresponde
 * a uma data de referência dado o dia de início do ciclo (cycleStartDay).
 * Ex.: cycleStartDay = 16 -> de 01/04 a 15/04 aponta para Abril; de 16/04 em diante aponta para Maio.
 */
window.getActiveCycleTargetMonth = function (referenceDate = new Date(), cycleStartDay = window.getConfiguredCycleStartDay()) {
    const startDay = Math.max(1, Math.min(28, parseInt(cycleStartDay, 10) || window.DEFAULT_CYCLE_START_DAY));
    const y = referenceDate.getFullYear();
    const m = referenceDate.getMonth();

    // Ciclo civil (dia 1): sempre permanece no mês corrente
    if (startDay === 1) return { year: y, month: m };

    if (referenceDate.getDate() >= startDay) {
        const next = new Date(y, m + 1, 1);
        return { year: next.getFullYear(), month: next.getMonth() };
    }
    return { year: y, month: m };
};

/**
 * SSOT da Janela do Ciclo Financeiro para um mês de orçamento/fatura alvo (year, month 0-indexed).
 * Ex.: target = Maio/2025, cycleStartDay = 16 -> start = 16/04/2025, end = 15/05/2025.
 * Ex.: target = Maio/2025, cycleStartDay = 1  -> start = 01/05/2025, end = 31/05/2025.
 */
window.getFinancialCycleWindow = function (year, month, cycleStartDay = window.getConfiguredCycleStartDay(), referenceDate = new Date()) {
    const startDay = Math.max(1, Math.min(28, parseInt(cycleStartDay, 10) || window.DEFAULT_CYCLE_START_DAY));
    const toShort = (dt) => `${String(dt.getDate()).padStart(2, '0')}/${String(dt.getMonth() + 1).padStart(2, '0')}`;
    const MS_PER_DAY = 86400000;

    let startDate, endDate, prevYear, prevMonth, isCrossMonth;

    if (startDay === 1) {
        isCrossMonth = false;
        prevYear = year;
        prevMonth = month;
        const lastDay = new Date(year, month + 1, 0).getDate();
        startDate = new Date(year, month, 1, 0, 0, 0);
        endDate = new Date(year, month, lastDay, 23, 59, 59);
    } else {
        isCrossMonth = true;
        const prevRef = new Date(year, month - 1, 1);
        prevYear = prevRef.getFullYear();
        prevMonth = prevRef.getMonth();

        const prevMaxDay = new Date(prevYear, prevMonth + 1, 0).getDate();
        const currMaxDay = new Date(year, month + 1, 0).getDate();

        startDate = new Date(prevYear, prevMonth, Math.min(startDay, prevMaxDay), 0, 0, 0);
        endDate = new Date(year, month, Math.min(startDay - 1, currMaxDay), 23, 59, 59);
    }

    const startMid = new Date(startDate.getFullYear(), startDate.getMonth(), startDate.getDate());
    const endMid = new Date(endDate.getFullYear(), endDate.getMonth(), endDate.getDate());
    const refMid = new Date(referenceDate.getFullYear(), referenceDate.getMonth(), referenceDate.getDate());

    const totalDays = Math.max(1, Math.round((endMid - startMid) / MS_PER_DAY) + 1);
    let status = 'ativo';
    let elapsedDays = 0;
    let daysLeft = totalDays;
    let elapsedPct = 0;

    if (refMid < startMid) {
        status = 'futuro';
        elapsedDays = 0;
        daysLeft = totalDays;
        elapsedPct = 0;
    } else if (refMid > endMid) {
        status = 'encerrado';
        elapsedDays = totalDays;
        daysLeft = 0;
        elapsedPct = 100;
    } else {
        status = 'ativo';
        elapsedDays = Math.round((refMid - startMid) / MS_PER_DAY) + 1;
        daysLeft = Math.max(1, Math.round((endMid - refMid) / MS_PER_DAY) + 1);
        elapsedPct = Math.min(100, Math.max(0, (elapsedDays / totalDays) * 100));
    }

    return {
        cycleStartDay: startDay,
        cutoffDay: endDate.getDate(),
        isCrossMonth,
        prevYear,
        prevMonth,
        startDate,
        endDate,
        startIso: window.getLocalIsoDate(startDate),
        endIso: window.getLocalIsoDate(endDate),
        label: `${toShort(startDate)} a ${toShort(endDate)}`,
        status,
        totalDays,
        elapsedDays,
        daysLeft,
        elapsedPct
    };
};

/**
 * Fonte Única de Verdade para conversão Data Real da Compra -> Data da Fatura.
 * Compras a partir de cycleStartDay (padrão 16: d >= 16) viram para a fatura do mês seguinte;
 * compras até o corte (dia 15) ficam na fatura do mês atual.
 */
window.calculateInvoiceDate = function (rawIsoDate, paymentMethod, tipo = 'despesa', options = {}) {
    if (typeof rawIsoDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(rawIsoDate)) {
        return rawIsoDate;
    }

    const {
        applyInvoiceRule = true,
        cycleStartDay = null,
        cutoffDay = null,
        cutoffInclusive = true
    } = options;

    if (!applyInvoiceRule || tipo === 'receita') return rawIsoDate;

    const config = window.PAYMENT_CONFIG && window.PAYMENT_CONFIG[paymentMethod];
    if (!config || !config.defaultDueDay) return rawIsoDate;

    const [y, m, d] = rawIsoDate.split('-').map(Number);

    let turnsMonth = false;
    if (cycleStartDay !== null && cycleStartDay !== undefined) {
        const safeStart = Math.max(1, Math.min(28, parseInt(cycleStartDay, 10) || window.DEFAULT_CYCLE_START_DAY));
        turnsMonth = safeStart > 1 && d >= safeStart;
    } else if (cutoffDay !== null && cutoffDay !== undefined) {
        // Compatibilidade retroativa caso algum chamador envie cutoffDay explicitamente
        const safeCutoff = Math.max(1, Math.min(28, parseInt(cutoffDay, 10) || window.DEFAULT_CARD_CUTOFF_DAY));
        turnsMonth = cutoffInclusive ? (d >= safeCutoff) : (d > safeCutoff);
    } else {
        const effectiveStart = (typeof window.getConfiguredCycleStartDay === 'function'
            ? window.getConfiguredCycleStartDay()
            : null) || config.defaultCycleStartDay || window.DEFAULT_CYCLE_START_DAY;
        turnsMonth = effectiveStart > 1 && d >= effectiveStart;
    }

    let targetYear = y;
    let targetMonth = m;
    if (turnsMonth) {
        targetMonth += 1;
        if (targetMonth > 12) {
            targetMonth = 1;
            targetYear += 1;
        }
    }

    return `${targetYear}-${String(targetMonth).padStart(2, '0')}-${String(config.defaultDueDay).padStart(2, '0')}`;
};

/**
 * Resolve a data sugerida para o formulário de criação conforme o meio de pagamento.
 * - Retorna null se `!isAuto` (protege datas editadas manualmente pelo usuário)
 *   ou se o método não possui regra própria (ex.: Sem método).
 * - Débito (`suggestToday: true`): retorna a data local de hoje.
 * - Cartões (`defaultDueDay`): preserva a regra atual do formulário (`day > 25` avança mês).
 *   Nota: regra distinta de `calculateInvoiceDate` (que usa `cycleStartDay = 16` para importação).
 */
window.resolveSuggestedDate = function (methodKey, { isAuto = true, now = new Date() } = {}) {
    if (!isAuto) return null;

    const config = window.PAYMENT_CONFIG && window.PAYMENT_CONFIG[methodKey];
    if (!config) return null;

    if (config.suggestToday) {
        return window.getLocalIsoDate(now);
    }

    if (!config.defaultDueDay) {
        return null;
    }

    let year = now.getFullYear();
    let month = now.getMonth() + 1;
    if (now.getDate() > 25) {
        month += 1;
        if (month > 12) {
            month = 1;
            year += 1;
        }
    }

    return `${year}-${String(month).padStart(2, '0')}-${String(config.defaultDueDay).padStart(2, '0')}`;
};
