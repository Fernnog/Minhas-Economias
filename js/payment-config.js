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
window.DEFAULT_CARD_CUTOFF_DAY = 15;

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
        defaultCutoffDay: 15, // Dia padrão de virada da fatura Passaí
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
        defaultCutoffDay: 15, // Dia padrão de virada da fatura CEF
        svg: `<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
                <rect x="1" y="4" width="22" height="16" rx="2"></rect>
                <line x1="1" y1="10" x2="23" y2="10"></line>
                <line x1="6" y1="15" x2="12" y2="15"></line>
              </svg>`
    }
};

/**
 * Fonte Única de Verdade para conversão de Data Real da Compra -> Data da Fatura.
 * Usa aritmética inteira pura (imune a fuso horário e estouro de meses curtos).
 *
 * @param {string} rawIsoDate - Data da compra no formato AAAA-MM-DD
 * @param {string} paymentMethod - 'cartao2' | 'cartao1' | 'debito' | ''
 * @param {string} tipo - 'despesa' | 'receita'
 * @param {object} [options] - { applyInvoiceRule: boolean, cutoffDay: number, cutoffInclusive: boolean }
 */
window.calculateInvoiceDate = function (rawIsoDate, paymentMethod, tipo = 'despesa', options = {}) {
    if (typeof rawIsoDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(rawIsoDate)) {
        return rawIsoDate;
    }

    const {
        applyInvoiceRule = true,
        cutoffDay = window.DEFAULT_CARD_CUTOFF_DAY,
        cutoffInclusive = true // true: dia >= 15 vira mês; false: dia > 15 vira mês
    } = options;

    // Receitas e lançamentos sem conversão preservam a data real
    if (!applyInvoiceRule || tipo === 'receita') return rawIsoDate;

    const config = window.PAYMENT_CONFIG && window.PAYMENT_CONFIG[paymentMethod];
    if (!config || !config.defaultDueDay) return rawIsoDate;

    const [y, m, d] = rawIsoDate.split('-').map(Number);
    const effectiveCutoff = cutoffDay || config.defaultCutoffDay || window.DEFAULT_CARD_CUTOFF_DAY;

    let targetYear = y;
    let targetMonth = m;
    const turnsMonth = cutoffInclusive ? (d >= effectiveCutoff) : (d > effectiveCutoff);

    if (turnsMonth) {
        targetMonth += 1;
        if (targetMonth > 12) {
            targetMonth = 1;
            targetYear += 1;
        }
    }

    return `${targetYear}-${String(targetMonth).padStart(2, '0')}-${String(config.defaultDueDay).padStart(2, '0')}`;
};
