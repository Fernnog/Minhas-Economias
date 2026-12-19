// === STATE MANAGEMENT ===
let transactions = JSON.parse(localStorage.getItem('fin_transactions')) || [];

// Estado enxuto do formulário (derivado do valor real do DOM, sem flags paralelas)
let _lastAutoDate = null;
let _returnToDraftForm = false;
let _pendingDraftCategory = null;

function getSmartDefaultDateString(methodKey = window.DEFAULT_PAYMENT_METHOD || 'cartao2') {
    if (typeof window.resolveSuggestedDate === 'function') {
        return window.resolveSuggestedDate(methodKey, { isAuto: true }) || window.getLocalIsoDate();
    }
    return '';
}

/**
 * Verifica se o formulário está em modo de edição (lançamento comum, parcelado ou exceção recorrente).
 */
function isFormInEditMode() {
    const transId = document.getElementById('trans-id')?.value;
    const exceptionParent = document.getElementById('trans-exception-parent')?.value;
    return Boolean(transId || exceptionParent);
}

function _updateDateHint(methodValue) {
    const hintEl = document.getElementById('trans-date-hint');
    const dateInput = document.getElementById('trans-date');
    if (!hintEl || !dateInput) return;

    const isAuto = !isFormInEditMode() && Boolean(_lastAutoDate) && dateInput.value === _lastAutoDate;
    const config = window.PAYMENT_CONFIG && window.PAYMENT_CONFIG[methodValue];

    if (!isAuto || !config) {
        hintEl.textContent = '';
        hintEl.classList.add('hidden');
        return;
    }

    if (config.suggestToday) {
        hintEl.textContent = 'Sugestão automática: hoje (Débito)';
        hintEl.classList.remove('hidden');
    } else if (config.defaultDueDay) {
        hintEl.textContent = `Sugestão automática: vencimento ${config.label} (dia ${config.defaultDueDay})`;
        hintEl.classList.remove('hidden');
    } else {
        hintEl.textContent = '';
        hintEl.classList.add('hidden');
    }
}

function _applySuggestedDate(dateInput, newDateValue, { flash = true } = {}) {
    if (!dateInput || !newDateValue) return;
    const changed = dateInput.value !== newDateValue;
    dateInput.value = newDateValue;
    _lastAutoDate = newDateValue;

    if (flash && changed) {
        dateInput.classList.remove('date-updated-flash');
        void dateInput.offsetWidth; // Reflow síncrono apenas quando há mudança real via clique
        dateInput.classList.add('date-updated-flash');
    }
}

function syncDateWithPaymentMethod(methodValue) {
    if (isFormInEditMode()) return; // Trava crítica: nunca altera datas no modo de edição

    const dateInput = document.getElementById('trans-date');
    if (!dateInput || typeof window.resolveSuggestedDate !== 'function') return;

    // Derivado diretamente do valor real do campo (sem estado paralelo)
    const isAuto = !dateInput.value || dateInput.value === _lastAutoDate;
    const suggested = window.resolveSuggestedDate(methodValue, { isAuto });

    if (suggested) {
        _applySuggestedDate(dateInput, suggested, { flash: true });
    }
    _updateDateHint(methodValue);
}

function _clearDraftReturnState() {
    _returnToDraftForm = false;
    _pendingDraftCategory = null;
    document.getElementById('btn-return-to-draft')?.classList.add('hidden');
}

/**
 * Restaura o formulário de lançamento para o estado limpo de criação (Padrão: CEF + Dia 25).
 */
function resetTransactionForm() {
    const defaultMethod = window.DEFAULT_PAYMENT_METHOD || 'cartao2';
    _clearDraftReturnState();
    if (form) form.reset();
    unlockRecurrenceField();
    setPaymentChip(defaultMethod);

    const idEl = document.getElementById('trans-id');
    const exParentEl = document.getElementById('trans-exception-parent');
    const exDateEl = document.getElementById('trans-exception-date');
    const scopeContainer = document.getElementById('edit-scope-container');
    const btnSave = document.getElementById('btn-save');
    const transDateInput = document.getElementById('trans-date');

    if (idEl) idEl.value = '';
    if (exParentEl) exParentEl.value = '';
    if (exDateEl) exDateEl.value = '';
    if (scopeContainer) scopeContainer.classList.add('hidden');
    if (btnSave) btnSave.innerText = 'Salvar Lançamento';

    const initialDate = getSmartDefaultDateString(defaultMethod);
    _applySuggestedDate(transDateInput, initialDate, { flash: false });
    _updateDateHint(defaultMethod);
}

window.startNewTransaction = function () {
    // Se o usuário saiu temporariamente para criar uma subcategoria, retoma o rascunho em vez de apagá-lo
    if (_returnToDraftForm) {
        resumeTransactionDraft();
        return;
    }
    resetTransactionForm();
    showView('form');
};

window.openCategoryManagerFromForm = function () {
    _returnToDraftForm = true;
    showView('budget');

    const panel = document.getElementById('category-manager-panel');
    const returnBtn = document.getElementById('btn-return-to-draft');
    const input = document.getElementById('new-category-input');

    if (returnBtn) returnBtn.classList.remove('hidden');
    if (panel) {
        panel.open = true;
        panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
    if (input) setTimeout(() => input.focus(), 200);
};

window.resumeTransactionDraft = function () {
    const newCat = _pendingDraftCategory;
    _clearDraftReturnState();
    showView('form');

    if (newCat && categorySelect && Array.from(categorySelect.options).some(o => o.value === newCat)) {
        categorySelect.value = newCat;
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
};

window.onSubcategoryCreated = function (categoryName) {
    if (_returnToDraftForm) {
        _pendingDraftCategory = categoryName;
    }
};
let categories = JSON.parse(localStorage.getItem('fin_categories')) || ['Alimentação', 'Moradia', 'Transporte', 'Salário', 'Lazer'];
let pinnedBudgets = JSON.parse(localStorage.getItem('fin_pinned_budgets')) || [];

let _expenseCache = {}; // Cache para otimização de renderização

window.invalidateExpenseCache = function () {
    _expenseCache = {};
};

/**
 * FONTE ÚNICA DE VERDADE (SSOT) PARA VISIBILIDADE DE TRANSAÇÕES
 * Decide se uma transação deve existir (ser contabilizada/renderizada) em um mês específico.
 * Imune a timezones (usa string lexicográfica YYYY-MM).
 */
window.isTransactionActiveInMonth = function(t, targetYear, targetMonth) {
    const targetMonthStr = `${targetYear}-${String(targetMonth + 1).padStart(2, '0')}`;
    const tOriginMonthStr = t.date.slice(0, 7); // Ex: "2024-05"

    // 1. CHECAGEM DE EXCEÇÃO (A transação foi pulada/mutada neste mês exato?)
    if (t.skippedDates && t.skippedDates.some(sd => sd.startsWith(targetMonthStr))) {
        return false;
    }

    // 2. CHECAGEM DE ENCERRAMENTO (A recorrência foi cancelada ANTES deste mês?)
    if (t.recurrenceEndDate) {
        const endMonthStr = t.recurrenceEndDate.slice(0, 7);
        if (targetMonthStr >= endMonthStr) {
            return false;
        }
    }

    // 3. É O MÊS DE ORIGEM?
    if (tOriginMonthStr === targetMonthStr) {
        return true;
    }

    // 4. É RECORRENTE DE UM MÊS PASSADO?
    if (t.isRecurring && tOriginMonthStr < targetMonthStr) {
        return true;
    }

    return false;
};

/**
 * FONTE ÚNICA DA VERDADE (SSOT) - Cálculo de Saldo Cumulativo
 * Avalia todo o histórico de transações, projetando recorrências corretamente (respeitando meses curtos).
 */
window.calculateCumulativeBalanceUpTo = function(targetDateObj) {
    let total = 0;
    const targetYear = targetDateObj.getFullYear();
    const targetMonth = targetDateObj.getMonth();

    transactions.forEach(t => {
        const dataOrigem = new Date(t.date + 'T00:00:00');
        const amountSigned = t.type === 'receita' ? t.amount : -t.amount;

        if (!t.isRecurring) {
            const monthStr = t.date.slice(0, 7);
            if (t.skippedDates && t.skippedDates.includes(monthStr)) return;
            if (dataOrigem <= targetDateObj) total += amountSigned;
        } else {
            let iterYear = dataOrigem.getFullYear();
            let iterMonth = dataOrigem.getMonth();

            while (iterYear < targetYear || (iterYear === targetYear && iterMonth <= targetMonth)) {
                const iterMonthStr = `${iterYear}-${String(iterMonth + 1).padStart(2, '0')}`;
                
                // Quebra se a recorrência terminou
                if (t.recurrenceEndDate && iterMonthStr >= t.recurrenceEndDate.slice(0, 7)) break;

                // Processa se a parcela não foi pulada/mutada
                if (!(t.skippedDates && t.skippedDates.some(sd => sd.startsWith(iterMonthStr)))) {
                    const diaOriginal = dataOrigem.getDate();
                    const ultimoDiaDoMesIterado = new Date(iterYear, iterMonth + 1, 0).getDate();
                    // Proteção contra o "Bug do dia 31"
                    const diaSeguro = Math.min(diaOriginal, ultimoDiaDoMesIterado);
                    const dataProjetada = new Date(iterYear, iterMonth, diaSeguro);

                    if (dataProjetada <= targetDateObj) total += amountSigned;
                }

                iterMonth++;
                if (iterMonth > 11) { iterMonth = 0; iterYear++; }
            }
        }
    });
    return total;
};

/**
 * FUNÇÃO UTILITÁRIA GLOBAL — Fonte Única da Verdade para Gastos Mensais (Otimizada)
 */
window.getMonthExpenses = function(mesAlvo, anoAlvo, includeUncategorized = false) {
    const cacheKey = `${anoAlvo}-${mesAlvo}-${includeUncategorized}`;
    if (_expenseCache[cacheKey]) return _expenseCache[cacheKey];

    const expenses = {};
    
    transactions.forEach(t => {
        if (t.type !== 'despesa') return;
        if (!includeUncategorized && t.category.toLowerCase() === 'sem categoria') return;
        
        if (window.isTransactionActiveInMonth(t, anoAlvo, mesAlvo)) {
            expenses[t.category] = (expenses[t.category] || 0) + t.amount;
        }
    });

    _expenseCache[cacheKey] = expenses; // Armazena no cache
    return expenses;
};

/**
 * FUNÇÃO UTILITÁRIA GLOBAL — Receitas por Categoria num mês/ano
 */
window.getMonthIncome = function(mesAlvo, anoAlvo) {
    const income = {};
    transactions.forEach(t => {
        if (t.type !== 'receita') return;
        if (window.isTransactionActiveInMonth(t, anoAlvo, mesAlvo)) {
            income[t.category] = (income[t.category] || 0) + t.amount;
        }
    });
    return income;
};

window.cyclePaymentMethod = function() {
    const hiddenInput = document.getElementById('trans-payment-method');
    const toggleEl    = document.getElementById('payment-chip-toggle');
    if (!hiddenInput || !toggleEl) return;

    const currentIndex = PAYMENT_CYCLE.indexOf(hiddenInput.value);
    const nextIndex    = (currentIndex + 1) % PAYMENT_CYCLE.length;
    const nextValue    = PAYMENT_CYCLE[nextIndex];
    const config       = PAYMENT_CONFIG[nextValue];

    hiddenInput.value = nextValue;

    PAYMENT_CYCLE.forEach(m => toggleEl.classList.remove(PAYMENT_CONFIG[m].clsToggle));
    toggleEl.classList.add(config.clsToggle);

    toggleEl.innerHTML = `
        <span class="chip-toggle-icon">${config.svg}</span>
        <span class="chip-toggle-label">${config.label}</span>
    `;
    
    toggleEl.style.transform = "scale(0.95)";
    setTimeout(() => toggleEl.style.transform = "", 100);

    // Atualiza a data sugerida somente se for um novo lançamento com data automática
    syncDateWithPaymentMethod(nextValue);
};

window.setPaymentChip = function(value) {
    const hiddenInput = document.getElementById('trans-payment-method');
    const toggleEl   = document.getElementById('payment-chip-toggle');
    if (!hiddenInput || !toggleEl) return;

    const safeValue = PAYMENT_CYCLE.includes(value) ? value : '';
    const config    = PAYMENT_CONFIG[safeValue];

    hiddenInput.value = safeValue;
    PAYMENT_CYCLE.forEach(m => toggleEl.classList.remove(PAYMENT_CONFIG[m].clsToggle));
    toggleEl.classList.add(config.clsToggle);
    toggleEl.innerHTML = `
        <span class="chip-toggle-icon">${config.svg}</span>
        <span class="chip-toggle-label">${config.label}</span>
    `;
};

// === NAVEGAÇÃO E UTILS ===
let dashboardMonthOffset = 0;

// Estado independente do gráfico de categorias (null = segue o painel)
let _chartMonth = null; // { year, month } ou null

/**
 * Expõe o contexto de data atual do gráfico de categorias de forma atômica
 * para o módulo de relatórios consumir a fonte da verdade correta.
 */
window.getChartContext = function() {
    if (_chartMonth !== null) {
        return _chartMonth;
    }
    // Fallback: Mês atual em visualização global (Dashboard)
    const hoje = new Date();
    const dataVisualizada = new Date(hoje.getFullYear(), hoje.getMonth() + (typeof dashboardMonthOffset !== 'undefined' ? dashboardMonthOffset : 0), 1);
    return { year: dataVisualizada.getFullYear(), month: dataVisualizada.getMonth() };
};

// === TOAST DELEGATION ===
// Mantém compatibilidade com chamadas legadas delegando para o módulo central
window.showToast = function(message) {
    if (typeof ToastModule !== 'undefined') {
        ToastModule.show(message);
    } else {
        console.warn('[Fallback Toast]:', message);
    }
};

// === DOM ELEMENTS ===
const form = document.getElementById('transaction-form');
const categorySelect = document.getElementById('trans-category');
const recurrenceSelect = document.getElementById('trans-recurrence-type');
const parcelasContainer = document.getElementById('parcelas-container');
const amountInput = document.getElementById('trans-amount');
const dashboardView = document.getElementById('dashboard-view');
const managementView = document.getElementById('management-view');

// === UTILITÁRIO: TRAVA VISUAL DO CAMPO TIPO DE REPETIÇÃO ===

/**
 * Exibe o valor correto do tipo de repetição e bloqueia o campo visualmente,
 * pois no modo de edição ele não tem influência funcional.
 * @param {'recorrente'|'parcelada'|'unica'} value - Valor a ser exibido
 */
function lockRecurrenceField(value) {
    const sel = document.getElementById('trans-recurrence-type');
    if (!sel) return;
    sel.value = value;
    sel.classList.add('select-locked');
    // Garante que o container de parcelas não apareça desnecessariamente
    if (parcelasContainer) parcelasContainer.classList.add('hidden');
}

/**
 * Restaura o campo ao estado interativo padrão (usado após salvar/resetar).
 */
function unlockRecurrenceField() {
    const sel = document.getElementById('trans-recurrence-type');
    if (!sel) return;
    sel.classList.remove('select-locked');
}

// =========================================================

function notifyCategoryChange() {
    saveData();
    updateCategorySelect();
    if (typeof BudgetModule !== 'undefined' && typeof BudgetModule.updateCategoryOptions === 'function') {
        BudgetModule.updateCategoryOptions();
    }
}

if(recurrenceSelect) {
    recurrenceSelect.addEventListener('change', (e) => {
        e.target.value === 'parcelada' ? parcelasContainer.classList.remove('hidden') : parcelasContainer.classList.add('hidden');
    });
}

if (amountInput) {
    amountInput.addEventListener('input', function(e) {
        let value = e.target.value.replace(/\D/g, "");
        if (value === "") { e.target.value = ""; return; }
        value = (parseInt(value) / 100).toFixed(2) + "";
        value = value.replace(".", ",");
        value = value.replace(/(\d)(\d{3})(\d{3}),/g, "$1.$2.$3,");
        value = value.replace(/(\d)(\d{3}),/g, "$1.$2,");
        e.target.value = value;
    });
}

function populateCategoryGroups() {
    if (typeof CategoryGroups === 'undefined') return;
    const esc = (s) => (typeof window.escapeHtml === 'function' ? window.escapeHtml(s) : String(s ?? ''));

    const parents = CategoryGroups.getFixedParents();
    const optionsHTML = '<option value="">— Sem vínculo (Outros) —</option>' +
        parents.map(p => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('');

    const selectPainel = document.getElementById('category-manager-parent');
    if (selectPainel) selectPainel.innerHTML = optionsHTML;
}

function init() {
    document.querySelectorAll('dialog').forEach(d => {
        d.addEventListener('click', e => {
            if (e.target === d && d.dataset.noBackdropClose !== 'true') d.close();
        });
    });

    document.getElementById('btn-next-month')?.addEventListener('click', () => {
        if (dashboardMonthOffset < 2) { dashboardMonthOffset++; updateDashboardData(); }
    });

    document.getElementById('btn-prev-month')?.addEventListener('click', () => {
        if (dashboardMonthOffset > 0) { dashboardMonthOffset--; updateDashboardData(); }
    });

    if (!categories.includes('Sem Categoria')) {
        categories.push('Sem Categoria');
        notifyCategoryChange();
    }
    
    const headerDate = document.getElementById('header-date');
    if (headerDate) headerDate.innerText = new Date().toLocaleDateString('pt-BR');
    
    resetTransactionForm();

    // Listener apenas cosmético: oculta o micro-texto quando o usuário edita a data manualmente
    const transDateInput = document.getElementById('trans-date');
    if (transDateInput) {
        const refreshHint = () => _updateDateHint(document.getElementById('trans-payment-method')?.value || '');
        transDateInput.addEventListener('input', refreshHint);
        transDateInput.addEventListener('change', refreshHint);
    }

    populateCategoryGroups();
    
    // CategoryManager deve iniciar antes dos módulos que consomem 'categories'
    if (typeof CategoryManager !== 'undefined') CategoryManager.init();

    updateCategorySelect();
    
    // --- INÍCIO: Inicialização Segura de Módulos (Try/Catch) ---
    try {
        if (typeof ExtractModule !== 'undefined') ExtractModule.init();
    } catch (error) { console.error('Erro ao iniciar ExtractModule:', error); }

    try {
        if (typeof BudgetModule !== 'undefined') BudgetModule.init();
    } catch (error) { console.error('Erro ao iniciar BudgetModule:', error); }

    try {
        // Inicia a funcionalidade de cards de sincronização apenas se já existir
        if (typeof SyncModule !== 'undefined') SyncModule.init();
    } catch (error) { console.error('Erro ao iniciar SyncModule:', error); }
    // --- FIM: Inicialização Segura ---

    // Picker independente do card de Despesas e Receitas por Categoria
    const chartPicker = document.getElementById('chart-month-picker');
    if (chartPicker) {
        const hoje = new Date();
        chartPicker.value = `${hoje.getFullYear()}-${String(hoje.getMonth() + 1).padStart(2, '0')}`;
        chartPicker.addEventListener('change', (e) => {
            if (!e.target.value) return;
            const [y, m] = e.target.value.split('-');
            _chartMonth = { year: parseInt(y), month: parseInt(m) - 1 };
            _renderChartContent(_chartMonth.month, _chartMonth.year);
            _updateChartMonthChip(_chartMonth.month, _chartMonth.year);
        });
    }

    updateAllViews();

    setTimeout(() => {
        if (typeof BudgetProjectorModule !== 'undefined') {
            BudgetProjectorModule.checkAndNotify();
        }
    }, 1200);
}

window.showDashboard = function() {
    _clearDraftReturnState();
    managementView.classList.add('hidden');
    dashboardView.classList.remove('hidden');
    
    const dock = document.getElementById('global-dock');
    if (dock) dock.classList.remove('dock-collapsed');
    
    updateAllViews();
};

/**
 * Navegação Rápida: Altera o DOM visualmente sem recalcular dados.
 * Atualizado com animação CSS forçada via Reflow (Synchronous Layout).
 */
function fastNavigateToDashboard() {
    _clearDraftReturnState();
    const mgmtView = document.getElementById('management-view');
    const dashView = document.getElementById('dashboard-view');
    
    if (mgmtView) mgmtView.classList.add('hidden');
    if (dashView) {
        dashView.classList.remove('hidden');
        dashView.classList.remove('fade-in-fast');
        void dashView.offsetWidth; 
        dashView.classList.add('fade-in-fast');
    }
    
    const dock = document.getElementById('global-dock');
    if (dock) dock.classList.remove('dock-collapsed');
    
    window.scrollTo({ top: 0, behavior: 'instant' });
}

window.showView = function(targetView) {
    const targetEl = document.getElementById(`view-${targetView}`);
    
    // 1. Padrão Early Return (Fail-Fast): Valida existência antes de alterar UI
    if (!targetEl) {
        console.error(`[Router] Tela solicitada não existe no DOM: view-${targetView}`);
        if (typeof showToast === 'function') {
            showToast('Erro: A tela solicitada está indisponível no momento.');
        }
        return; // Aborta a operação, mantendo a tela atual intacta
    }

    // 2. Transição Segura de Estado
    if (targetView !== 'budget' && targetView !== 'form') {
        _clearDraftReturnState();
    }
    dashboardView.classList.add('hidden');
    managementView.classList.remove('hidden');
    
    // Oculta as demais sub-telas
    const subViews = ['view-form', 'view-extract', 'view-budget', 'view-charts'];
    subViews.forEach(viewId => {
        const viewEl = document.getElementById(viewId);
        if (viewEl) viewEl.classList.add('hidden');
    });
    
    // Exibe a tela alvo
    targetEl.classList.remove('hidden');
    
    // 3. Gerenciamento do Dock Global
    const dock = document.getElementById('global-dock');
    if (dock) {
        if (targetView === 'form') {
            dock.classList.add('dock-collapsed');
        } else {
            dock.classList.remove('dock-collapsed');
        }
    }
    
    // 4. Delegação de Renderização Baseada na Rota
    if (targetView === 'budget' && typeof BudgetModule !== 'undefined') BudgetModule.render();
    if (targetView === 'charts') updateDashboardData(); 
};

function saveData() {
    localStorage.setItem('fin_transactions', JSON.stringify(transactions));
    localStorage.setItem('fin_categories', JSON.stringify(categories));
    _expenseCache = {}; // Invalida o cache ao salvar mutações no BD
}

function updateAllViews() {
    updateDashboardData();
    if (typeof ExtractModule !== 'undefined') ExtractModule.render();
}

function updateDashboardData() {
    const hoje = new Date();
    const anoBase = hoje.getFullYear();
    const mesBase = hoje.getMonth();
    const dataVisualizada = new Date(anoBase, mesBase + dashboardMonthOffset, 1);
    const mesAtual = dataVisualizada.getMonth();
    const anoAtual = dataVisualizada.getFullYear();
    const isMesCorrente = dashboardMonthOffset === 0;

    const monthLabel = document.getElementById('dashboard-month-label');
    if (monthLabel) {
        const nomeMes = dataVisualizada.toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });
        monthLabel.textContent = nomeMes.charAt(0).toUpperCase() + nomeMes.slice(1);
    }

    const animatableCards = [document.getElementById('card-saldo-atual'), document.getElementById('card-saldo-mes')].filter(Boolean);
    animatableCards.forEach(card => {
        card.classList.remove('card-animating');
        void card.offsetWidth; 
        card.classList.add('card-animating');
    });

    const btnPrev = document.getElementById('btn-prev-month');
    const btnNext = document.getElementById('btn-next-month');
    if (btnPrev) btnPrev.disabled = isMesCorrente;
    if (btnNext) btnNext.disabled = dashboardMonthOffset >= 2;

    const cardAtualEl = document.getElementById('card-saldo-atual');
    if (cardAtualEl) isMesCorrente ? cardAtualEl.classList.remove('hidden') : cardAtualEl.classList.add('hidden');

    const cardSaldoMesLabel = document.getElementById('card-saldo-mes-label');
    const cardMesEl = document.getElementById('card-saldo-mes');
    if (cardSaldoMesLabel) cardSaldoMesLabel.textContent = isMesCorrente ? 'Projeção Final do Mês' : 'Saldo Final Previsto';
    if (cardMesEl) isMesCorrente ? cardMesEl.classList.remove('future-month') : cardMesEl.classList.add('future-month');

    let saldoAtualTotal = 0;
    let saldoFimMesTotal = 0;
    const gastosPorCategoria = getMonthExpenses(mesAtual, anoAtual); // PRESERVADO PARA NÃO QUEBRAR OS GRÁFICOS
    
    // NOVA ARQUITETURA: Uso do Motor SSOT
    // Calcula o limite do mês atual para a projeção final
    const ultimoDiaDoMes = new Date(anoAtual, mesAtual + 1, 0, 23, 59, 59);
    
    // Se estamos vendo o mês corrente, calcula até o dia de hoje. Se for mês passado/futuro, calcula o mês cheio.
    const dataAlvoAtual = isMesCorrente ? hoje : ultimoDiaDoMes;

    saldoAtualTotal = window.calculateCumulativeBalanceUpTo(dataAlvoAtual);
    saldoFimMesTotal = window.calculateCumulativeBalanceUpTo(ultimoDiaDoMes);

    const saldoAtualDisplay = document.getElementById('saldo-atual-display');
    const saldoFimMesDisplay = document.getElementById('saldo-fim-mes-display');
    if (saldoAtualDisplay) saldoAtualDisplay.innerText = saldoAtualTotal.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
    if (saldoFimMesDisplay) saldoFimMesDisplay.innerText = saldoFimMesTotal.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

    if (cardAtualEl) saldoAtualTotal < 0 ? cardAtualEl.classList.add('negative') : cardAtualEl.classList.remove('negative');
    if (cardMesEl) saldoFimMesTotal < 0 ? cardMesEl.classList.add('negative') : cardMesEl.classList.remove('negative');

    renderCategoryIncomeExpenseChart(gastosPorCategoria, mesAtual, anoAtual);
    renderPinnedBudgets(gastosPorCategoria, mesAtual, anoAtual);
}

function renderCategoryIncomeExpenseChart(gastos, mes, ano) {
    const targetMes = (_chartMonth !== null) ? _chartMonth.month : mes;
    const targetAno = (_chartMonth !== null) ? _chartMonth.year  : ano;

    _updateChartMonthChip(targetMes, targetAno);
    _renderChartContent(targetMes, targetAno);
}

function _updateChartMonthChip(mes, ano) {
    const chip = document.getElementById('chart-month-chip');
    if (!chip) return;
    const nome = new Date(ano, mes, 1).toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });
    chip.textContent = nome.charAt(0).toUpperCase() + nome.slice(1);
}

function _toggleGroupRows(groupId) {
    const children = document.querySelectorAll(`[data-child-of="${groupId}"]`);
    const chevron  = document.getElementById(`chv-${groupId}`);
    const isOpen   = chevron && chevron.textContent.trim() === '▼';

    children.forEach(row => {
        if (isOpen) {
            row.classList.add('hidden');
        } else {
            row.classList.remove('hidden');
            setTimeout(() => {
                row.querySelectorAll('[data-target-width]').forEach(bar => {
                    bar.style.width = bar.getAttribute('data-target-width');
                });
            }, 30);
        }
    });

    if (chevron) chevron.textContent = isOpen ? '▶' : '▼';
}

function _renderChartContent(mes, ano) {
    const chartContainer  = document.getElementById('category-chart');
    const totalsContainer = document.getElementById('category-chart-totals');
    if (!chartContainer || !totalsContainer) return;

    const fmt = v => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

    const gastos = getMonthExpenses(mes, ano, true);
    const receitas = getMonthIncome(mes, ano);

    const totalExp = Object.values(gastos).reduce((s, v) => s + v, 0);
    const totalInc = Object.values(receitas).reduce((s, v) => s + v, 0);
    const saldo    = totalInc - totalExp;
    const saldoClass = saldo >= 0 ? 'balance-pos' : 'balance-neg';

    totalsContainer.innerHTML = `
        <div class="chart-total-item">
            <span class="chart-total-label">Receitas</span>
            <span class="chart-total-value income">${fmt(totalInc)}</span>
        </div>
        <div class="chart-total-item">
            <span class="chart-total-label">Despesas</span>
            <span class="chart-total-value expense">${fmt(totalExp)}</span>
        </div>
        <div class="chart-total-item">
            <span class="chart-total-label">Saldo</span>
            <span class="chart-total-value ${saldoClass}">${fmt(saldo)}</span>
        </div>
    `;

    chartContainer.innerHTML = '';

    const catsInc = Object.keys(receitas).sort((a, b) => receitas[b] - receitas[a]);
    if (catsInc.length > 0) {
        const maxInc = receitas[catsInc[0]];
        const blockInc = document.createElement('div');
        blockInc.className = 'chart-section-block';
        blockInc.innerHTML = `<div class="chart-section-title">Receitas por Categoria</div>`;
        catsInc.forEach(cat => {
            const valor = receitas[cat];
            const pct   = (valor / maxInc * 100).toFixed(1);
            const row   = document.createElement('div');
            row.className = 'bar-row';
            row.innerHTML = `
                <div class="bar-label" title="${cat}">${cat}</div>
                <div class="bar-track"><div class="bar-fill-income" style="width:0%;" data-target-width="${pct}%"></div></div>
                <div class="bar-value">${fmt(valor)}</div>
            `;
            blockInc.appendChild(row);
        });
        chartContainer.appendChild(blockInc);
    }

    if (Object.keys(gastos).length > 0) {
        const blockExp = document.createElement('div');
        blockExp.className = 'chart-section-block';
        blockExp.innerHTML = `<div class="chart-section-title">Despesas por Categoria</div>`;

        const useGroups = typeof CategoryGroups !== 'undefined';

        if (useGroups) {
            const grouped = CategoryGroups.groupExpenses(gastos);
            const maxGroupTotal = grouped.length > 0 ? grouped[0].total : 1;

            grouped.forEach((g, idx) => {
                const pctParent = (g.total / maxGroupTotal * 100).toFixed(1);
                const groupId   = `grp-${g.parent.id}-${idx}`;

                const parentRow = document.createElement('div');
                parentRow.className = 'bar-row bar-row-parent';
                parentRow.setAttribute('data-group', groupId);
                parentRow.style.cursor = 'pointer';
                parentRow.innerHTML = `
                    <div class="bar-label bar-label-parent" title="${g.parent.name}" style="color:${g.parent.color}; font-weight:700;">
                        <span class="group-chevron" id="chv-${groupId}">▶</span>
                        ${g.parent.name}
                        <small style="font-weight:400; color:var(--text-light);">(${g.children.length})</small>
                    </div>
                    <div class="bar-track">
                        <div class="bar-fill" style="width:0%; background:${g.parent.color};" data-target-width="${pctParent}%"></div>
                    </div>
                    <div class="bar-value" style="color:${g.parent.color};">${fmt(g.total)}</div>
                `;
                parentRow.addEventListener('click', () => _toggleGroupRows(groupId));
                blockExp.appendChild(parentRow);

                const maxChild = g.children[0]?.value || 1;
                g.children.forEach(child => {
                    const pctChild = (child.value / maxChild * 100).toFixed(1);
                    const childRow = document.createElement('div');
                    childRow.className = 'bar-row bar-row-child hidden';
                    childRow.setAttribute('data-child-of', groupId);
                    childRow.style.paddingLeft = '1rem';
                    childRow.innerHTML = `
                        <div class="bar-label" title="${child.name}" style="font-size:0.85rem; color:var(--text-light);">
                            ↳ ${child.name}
                        </div>
                        <div class="bar-track">
                            <div class="bar-fill bar-fill-child" style="width:0%; background:${g.parent.color}88;" data-target-width="${pctChild}%"></div>
                        </div>
                        <div class="bar-value" style="font-size:0.85rem;">${fmt(child.value)}</div>
                    `;
                    blockExp.appendChild(childRow);
                });
            });

        } else {
            const catsExp = Object.keys(gastos).sort((a, b) => gastos[b] - gastos[a]);
            const maxExp = gastos[catsExp[0]];
            catsExp.forEach(cat => {
                const valor = gastos[cat];
                const pct   = (valor / maxExp * 100).toFixed(1);
                const row   = document.createElement('div');
                row.className = 'bar-row';
                row.innerHTML = `
                    <div class="bar-label" title="${cat}">${cat}</div>
                    <div class="bar-track"><div class="bar-fill" style="width:0%;" data-target-width="${pct}%"></div></div>
                    <div class="bar-value">${fmt(valor)}</div>
                `;
                blockExp.appendChild(row);
            });
        }

        chartContainer.appendChild(blockExp);
    }

    if (catsInc.length === 0 && Object.keys(gastos).length === 0) {
        chartContainer.innerHTML = '<p style="text-align:center; color:#888; font-size:0.9rem;">Nenhum lançamento registrado para este mês.</p>';
    }

    setTimeout(() => {
        document.querySelectorAll('#category-chart .bar-fill, #category-chart .bar-fill-income').forEach(bar => {
            bar.style.width = bar.getAttribute('data-target-width');
        });
    }, 50);
}


function updateCategorySelect() {
    if (!categorySelect) return;
    const previousValue = categorySelect.value;
    categorySelect.innerHTML = '';

    const useGroups = typeof CategoryGroups !== 'undefined';

    if (useGroups) {
        const groups = CategoryGroups.getGroups();
        const assignedSet = new Set();

        groups.forEach(g => {
            const subs = g.subcategories.filter(s => categories.includes(s));
            if (subs.length === 0) return;
            const optgroup = document.createElement('optgroup');
            optgroup.label = g.name;
            subs.sort().forEach(cat => {
                const opt = document.createElement('option');
                opt.value = cat;
                opt.textContent = cat;
                optgroup.appendChild(opt);
                assignedSet.add(cat);
            });
            categorySelect.appendChild(optgroup);
        });

        const ungrouped = categories.filter(c => !assignedSet.has(c) && c !== 'Sem Categoria' && c !== 'A revisar' && c.toLowerCase() !== 'sem category');
        if (ungrouped.length > 0) {
            const grpOthers = document.createElement('optgroup');
            grpOthers.label = 'Outros';
            ungrouped.sort().forEach(cat => {
                const opt = document.createElement('option');
                opt.value = cat;
                opt.textContent = cat;
                grpOthers.appendChild(opt);
            });
            categorySelect.appendChild(grpOthers);
        }

        const optRev = document.createElement('option');
        optRev.value = 'A revisar';
        optRev.textContent = 'A revisar';
        categorySelect.appendChild(optRev);

        const optSem = document.createElement('option');
        optSem.value = 'Sem Categoria';
        optSem.textContent = 'Sem Categoria';
        categorySelect.appendChild(optSem);

    } else {
        let uniqueCats = [...new Set(categories.map(c => c.trim()))];
        const regularCats = uniqueCats
            .filter(c => c.toLowerCase() !== 'sem category' && c.toLowerCase() !== 'sem categoria' && c !== 'A revisar')
            .sort();
        categories = [...regularCats, 'A revisar', 'Sem Categoria'];
        categories.forEach(cat => {
            const option = document.createElement('option');
            option.value = cat;
            option.innerText = cat;
            categorySelect.appendChild(option);
        });
    }

    // Restaura seleção anterior se ainda existir na lista (evita resetar rascunho em preenchimento)
    if (previousValue && Array.from(categorySelect.options).some(o => o.value === previousValue)) {
        categorySelect.value = previousValue;
    }
}

function renderPinnedBudgets(gastosDoMes, mesAtual, anoAtual) {
    const container = document.getElementById('pinned-budgets-container');
    if (!container) return;
    
    if (mesAtual === undefined) mesAtual = new Date().getMonth();
    if (anoAtual === undefined) anoAtual = new Date().getFullYear();
    
    const activeBudgets = (typeof BudgetModule !== 'undefined') ? BudgetModule.getBudgets() : [];
    
    if (pinnedBudgets.length === 0) {
        container.innerHTML = '<p style="color: var(--text-light); text-align: center; padding: 1rem;">Nenhum orçamento fixado.</p>';
        return;
    }

    const hoje = new Date();
    const isMesCorrente = (mesAtual === hoje.getMonth() && anoAtual === hoje.getFullYear());
    const referenceDate = isMesCorrente ? hoje : new Date(anoAtual, mesAtual, 15);
    
    const diasNoMes = new Date(anoAtual, mesAtual + 1, 0).getDate();
    const timePctBase = isMesCorrente ? Math.min((hoje.getDate() / diasNoMes) * 100, 100) : 100;

    container.innerHTML = pinnedBudgets.map(cat => {
        // 1. Configuração Padrão (Sem Projetor)
        let targetMonth = mesAtual;
        let targetYear = anoAtual;
        let isPacingActive = isMesCorrente; 
        let timePct = timePctBase;
        let cycleInfoHTML = "";

        // 2. Se a categoria usa o Projetor, alteramos o Mês Alvo (targetMonth)
        if (typeof BudgetProjectorModule !== 'undefined' && typeof BudgetProjectorModule.getProjectorData === 'function') {
            const projData = BudgetProjectorModule.getProjectorData(cat, referenceDate);
            
            if (projData && projData.isTracked) {
                targetMonth = projData.targetMonth; // Pode ser o mês atual ou o PRÓXIMO mês
                targetYear = projData.targetYear;
                timePct = projData.timePct;         // Percentual da fatura
                isPacingActive = isMesCorrente; 
                cycleInfoHTML = `<span class="cycle-badge" title="Período: ${projData.cycleLabel}">Ciclo: ${projData.cycleLabel}</span>`;
            }
        }

        // 3. AGORA SIM: Pegamos o dinheiro (R$) do Mês Alvo que definimos!
        // Se targetMonth mudou, puxamos os gastos dinamicamente via window.getMonthExpenses
        let spent = 0;
        if (targetMonth === mesAtual && targetYear === anoAtual) {
            spent = gastosDoMes[cat] || 0; 
        } else {
            // Lente mudou para o mês subsequente! Puxamos os dados contábeis dele.
            const gastosSubsequentes = window.getMonthExpenses(targetMonth, targetYear) || {};
            spent = gastosSubsequentes[cat] || 0;
        }

        // 4. Pegamos a meta (orçamento) configurada para esse mesmo Mês Alvo
        const targetYearMonthStr = `${targetYear}-${String(targetMonth + 1).padStart(2, '0')}`;
        const budget = activeBudgets.find(b => b.category === cat && (b.type === 'mensal' || b.targetMonth === targetYearMonthStr));
        
        let limit = budget ? budget.amount : 0;
        let percent = limit > 0 ? Math.min((spent / limit) * 100, 100) : (spent > 0 ? 100 : 0);
        
        let pacingStatus = 'status-ok';
        if (limit > 0) {
            if (percent > 90) pacingStatus = 'status-danger';
            else if (isPacingActive && percent > (timePct + 10)) pacingStatus = 'status-warning';
            else if (!isPacingActive && percent > 70) pacingStatus = 'status-warning';
        }

        const textStatus = pacingStatus;

        // Label dinâmica para deixar claro para o usuário se ele está vendo este mês ou o próximo
        const labelMesVisualizado = new Date(targetYear, targetMonth, 1).toLocaleDateString('pt-BR', { month: 'short' }).replace('.','').toUpperCase();

        const pacingHTML = isPacingActive ? `
            <div class="pace-indicator" title="Ritmo: Tempo vs Consumo">
                <div class="pace-track">
                    <div class="pace-time-bar" style="width: ${timePct}%;"></div>
                    <div class="pace-spend-bar ${pacingStatus}" style="width: ${percent}%;"></div>
                </div>
                <div class="pace-labels" style="display:flex; justify-content:space-between; align-items:center;">
                    <div style="display:flex; flex-direction:column;">
                        <span>⏱ ${timePct.toFixed(0)}% da fatura</span>
                        <span>💸 ${percent.toFixed(0)}% do limite de ${labelMesVisualizado}</span>
                    </div>
                    ${cycleInfoHTML}
                </div>
            </div>` : `
            <div class="progress-track" style="height: 6px; margin-top: 8px;">
                <div class="progress-fill ${textStatus}" style="width: ${percent}%;"></div>
            </div>`;

        const safeCat = typeof window.escapeHtml === 'function' ? window.escapeHtml(cat) : cat;
        return `
            <div class="pinned-card">
                <div class="pinned-card-header">
                    <button class="pinned-category-btn" data-category="${safeCat}" onclick="openCategoryTransactions(this.dataset.category, ${targetMonth}, ${targetYear})">
                        ${safeCat} <small style="opacity: 0.7; font-size: 0.75rem;">(${labelMesVisualizado})</small>
                    </button>
                    <span>${spent.toLocaleString('pt-BR', {style: 'currency', currency: 'BRL'})} / ${limit > 0 ? limit.toLocaleString('pt-BR', {style: 'currency', currency: 'BRL'}) : 'Sem Meta'}</span>
                </div>
                ${pacingHTML}
            </div>`;
    }).join('');
}

function _getMonthTransactionsByCategory(category, mesAlvo, anoAlvo) {
    const result = [];
    const mesStr = `${anoAlvo}-${String(mesAlvo + 1).padStart(2, '0')}`;

    transactions.forEach(t => {
        if (t.type !== 'despesa' || t.category !== category) return;

        if (window.isTransactionActiveInMonth(t, anoAlvo, mesAlvo)) {
            const isOriginMonth = t.date.slice(0, 7) === mesStr;
            const dataProjetada = isOriginMonth ? t.date : `${mesStr}-${t.date.slice(8, 10)}`;
            
            result.push({ 
                ...t, 
                date: dataProjetada, 
                isProjected: !isOriginMonth 
            });
        }
    });
    
    result.sort((a, b) => a.date.localeCompare(b.date)); // Sort veloz por string
    return result;
}

window.openCategoryTransactions = function(category, mes, ano) {
    const dialog   = document.getElementById('category-transactions-dialog');
    const titleEl  = document.getElementById('category-transactions-title');
    const contentEl = document.getElementById('category-transactions-content');
    if (!dialog || !titleEl || !contentEl) return;

    const txs = _getMonthTransactionsByCategory(category, mes, ano);
    const fmt = v => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
    const dataRef = new Date(ano, mes, 1);
    const nomeMes = dataRef.toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });
    const nomeMesCapitalizado = nomeMes.charAt(0).toUpperCase() + nomeMes.slice(1);

    titleEl.textContent = `${category} — ${nomeMesCapitalizado}`;

    const esc = (s) => (typeof window.escapeHtml === 'function' ? window.escapeHtml(s) : String(s ?? ''));
    const safeCategory = esc(category);

    if (txs.length === 0) {
        contentEl.innerHTML = `
            <p class="cat-tx-empty">
                Nenhum lançamento de despesa encontrado para <strong>${safeCategory}</strong> neste mês.
            </p>`;
    } else {
        const total = txs.reduce((acc, t) => acc + t.amount, 0);
        const count = txs.length;

        contentEl.innerHTML = `
            <div class="cat-tx-summary">
                <span>${count} lançamento${count !== 1 ? 's' : ''}</span>
                <span class="cat-tx-total">${fmt(total)}</span>
            </div>
            <ul class="cat-tx-list">
                ${txs.map(t => {
                    const dataFormatada = new Date(t.date + 'T00:00:00').toLocaleDateString('pt-BR');
                    const descricao = t.desc ? t.desc : '—';
                    const safeDesc = esc(descricao);
                    const badgeHTML = t.isProjected
                        ? `<span class="cat-tx-badge">Recorrente</span>`
                        : '';
                    return `
                        <li class="cat-tx-item${t.isProjected ? ' projected' : ''}">
                            <div class="cat-tx-info">
                                <span class="cat-tx-desc" title="${safeDesc}">${safeDesc}</span>
                                ${badgeHTML}
                            </div>
                            <div class="cat-tx-meta">
                                <span class="cat-tx-date">${dataFormatada}</span>
                                <span class="cat-tx-amount">${fmt(t.amount)}</span>
                            </div>
                        </li>`;
                }).join('')}
            </ul>`;
    }

    dialog.showModal();
};

form.addEventListener('submit', function(e) {
    e.preventDefault();
    
    const id = document.getElementById('trans-id').value;
    const type = document.getElementById('trans-type').value;
    const rawAmount = document.getElementById('trans-amount').value;
    const amount = parseFloat(rawAmount.replace(/\./g, '').replace(',', '.'));
    const category = document.getElementById('trans-category').value;
    const date = document.getElementById('trans-date').value;
    const desc = document.getElementById('trans-desc').value;
    const paymentMethod = document.getElementById('trans-payment-method')?.value || '';
    const recurrenceType = document.getElementById('trans-recurrence-type') ? document.getElementById('trans-recurrence-type').value : 'unica';
    const isRecurring = (recurrenceType === 'recorrente');
    const isParcelada = (recurrenceType === 'parcelada');
    const installments = parseInt(document.getElementById('trans-installments')?.value || 1);
    const exceptionParent = document.getElementById('trans-exception-parent')?.value;
    const exceptionDate = document.getElementById('trans-exception-date')?.value;

    const newItemsToSync = [];

    if (id) {
        const editScope = document.getElementById('trans-edit-scope')?.value;
        const isInstallmentEdit = id.includes('_');

        if (isInstallmentEdit && editScope === 'this_and_future') {
            const [baseId, currentIndexStr] = id.split('_');
            const currentIndex = parseInt(currentIndexStr);
            
            // Capturamos a nova data base que o usuário preencheu no formulário
            const newBaseDate = new Date(date + 'T00:00:00');

            transactions.forEach(t => {
                if (t.id.startsWith(baseId + '_')) {
                    const tIndex = parseInt(t.id.split('_')[1]);
                    
                    if (tIndex >= currentIndex) {
                        // Resgata o denominador original (ex: o "12" de "1/12") para não quebrar a edição
                        const totalInstallmentsMatch = t.desc.match(/\(\d+\/(\d+)\)$/);
                        const totalInst = totalInstallmentsMatch ? totalInstallmentsMatch[1] : installments;

                        // Atualiza valores financeiros e categorias
                        t.amount = amount;
                        t.type = type;
                        t.category = category;
                        t.paymentMethod = paymentMethod;
                        t.desc = desc.replace(/\(\d+\/\d+\)$/, '').trim() + ` (${tIndex + 1}/${totalInst})`;
                        
                        // CORREÇÃO: Reagendamento em Cascata
                        // Descobre quantos meses de diferença essa parcela tem da que estamos editando
                        const monthOffset = tIndex - currentIndex; 
                        
                        // Cria uma data espelho e empurra os meses para frente
                        const futureDate = new Date(newBaseDate);
                        futureDate.setMonth(futureDate.getMonth() + monthOffset);
                        
                        // Grava a nova data no formato YYYY-MM-DD
                        t.date = futureDate.toISOString().split('T')[0];

                        newItemsToSync.push(t);
                    }
                }
            });
        } else {
            const index = transactions.findIndex(t => t.id === id);
            const existing = index > -1 ? transactions[index] : {};
            const transactionData = {
                ...existing,
                id, type, amount, category, date, desc, isRecurring, paymentMethod
            };
            if (index > -1) {
                transactions[index] = transactionData;
            } else {
                transactions.push(transactionData);
            }
            newItemsToSync.push(transactionData);
        }
        document.getElementById('btn-save').innerText = 'Salvar Lançamento';
    } else {
        if (isParcelada) {
            const baseDate = new Date(date + 'T00:00:00');
            for (let i = 0; i < installments; i++) {
                const instDate = new Date(baseDate);
                instDate.setMonth(instDate.getMonth() + i);
                const instData = {
                    id: Date.now().toString() + "_" + i,
                    type, amount: amount, 
                    category, date: instDate.toISOString().split('T')[0], 
                    desc: `${desc} (${i + 1}/${installments})`, isRecurring: false, paymentMethod
                };
                transactions.push(instData);
                newItemsToSync.push(instData);
            }
        } else {
            if (exceptionParent) {
                const parentTx = transactions.find(t => t.id === exceptionParent);
                const editScope = document.getElementById('trans-edit-scope')?.value;
                
                if (parentTx) {
                    parentTx.skippedDates = parentTx.skippedDates || [];
                    // Garante que o mês exato da alteração não mostre a versão antiga
                    if (!parentTx.skippedDates.includes(exceptionDate)) {
                        parentTx.skippedDates.push(exceptionDate);
                    }

                    if (editScope === 'this_and_future') {
                        // Encapsula o término do contrato via string YYYY-MM
                        parentTx.recurrenceEndDate = exceptionDate;
                        newItemsToSync.push(parentTx);

                        const transactionData = { id: Date.now().toString(), type, amount, category, date, desc, isRecurring: true, paymentMethod };
                        transactions.push(transactionData);
                        newItemsToSync.push(transactionData);
                    } else {
                        // Scope: only_this
                        newItemsToSync.push(parentTx);

                        const transactionData = { id: Date.now().toString(), type, amount, category, date, desc, isRecurring: false, paymentMethod };
                        transactions.push(transactionData);
                        newItemsToSync.push(transactionData);
                    }
                }
            } else {
                const transactionData = { id: Date.now().toString(), type, amount, category, date, desc, isRecurring, paymentMethod };
                transactions.push(transactionData);
                newItemsToSync.push(transactionData);
            }
        }
    }

    // --- NOVA ARQUITETURA DE SALVAMENTO E UI NON-BLOCKING ---

    // FASE 1: INTEGRIDADE DE DADOS (Execução Imediata Síncrona)
    saveData(); 
    
    // FASE 2: RESET VISUAL DO FORMULÁRIO (Operações DOM Leves e Higienização de Estado)
    resetTransactionForm();

    // FASE 3: FEEDBACK E NAVEGAÇÃO RÁPIDA (UX Instântanea)
    showToast(id ? 'Lançamento atualizado com sucesso!' : 'Novo lançamento salvo!');
    fastNavigateToDashboard(); // Usa a navegação isolada para evitar duplo recálculo

    // Aciona o Indicador Visual de Segundo Plano
    const syncIndicator = document.getElementById('background-sync-indicator');
    if (syncIndicator) {
        syncIndicator.classList.add('active');
    }

    // FASE 4: PROCESSAMENTO PESADO EM SEGUNDO PLANO
    // O setTimeout(..., 60) devolve a thread para a GPU pintar a tela de Dashboard e o Toast.
    // Assim, o celular mostra a transição de tela SEM ENGASGOS antes de fazer a matemática.
    setTimeout(() => {
        
        // 4.1 Sync com Nuvem (Assíncrono via API, não bloqueia UI)
        if (typeof FirebaseModule !== 'undefined') {
            newItemsToSync.forEach(t => FirebaseModule.syncData('transactions', t));
        }

        // 4.2 O "Trabalho Pesado": Recálculos e montagem de gráficos
        updateAllViews();
        
        // 4.3 Finalização
        if (syncIndicator) {
            syncIndicator.classList.remove('active');
        }
    }, 60);

});

window.deleteTransaction = function(id) {
    const isInstallment = id.includes('_');

    if (isInstallment) {
        // Fluxo Inteligente para Parceladas
        const apagarFuturas = confirm('Esta é uma compra parcelada. Deseja excluir esta parcela e TODAS AS SEGUINTES (Cancelamento em lote)?\n\n[OK] = Apagar esta e as futuras\n[Cancelar] = Quero apagar apenas uma');
        
        if (apagarFuturas) {
            const [baseId, currentIndexStr] = id.split('_');
            const currentIndex = parseInt(currentIndexStr);
            
            // Remove a atual e todas com índice maior
            transactions = transactions.filter(t => {
                if (t.id.startsWith(baseId + '_')) {
                    const tIndex = parseInt(t.id.split('_')[1]);
                    if (tIndex >= currentIndex) {
                        if (typeof FirebaseModule !== 'undefined') FirebaseModule.deleteData('transactions', t.id);
                        return false; // Remove do array
                    }
                }
                return t.id !== id; // Segurança
            });
            
            saveData();
            updateAllViews();
            showToast('Parcelas excluídas em lote com sucesso!');
        } else {
            // Se recusou apagar em lote, confirma se quer apagar só aquela
            if (confirm('Deseja excluir APENAS esta parcela específica?')) {
                transactions = transactions.filter(t => t.id !== id);
                saveData();
                if (typeof FirebaseModule !== 'undefined') FirebaseModule.deleteData('transactions', id);
                updateAllViews();
                showToast('Parcela única excluída!');
            }
        }
    } else {
        // Fluxo Padrão (Compras únicas ou Recorrentes Originais)
        if (confirm('Deseja realmente excluir este lançamento?')) {
            transactions = transactions.filter(t => t.id !== id);
            saveData();
            if (typeof FirebaseModule !== 'undefined') FirebaseModule.deleteData('transactions', id);
            updateAllViews();
            showToast('Lançamento excluído com sucesso!');
        }
    }
};

window.editSingleProjected = function(id, date) {
    const parentId = id.replace('_proj', '');
    const parentTx = transactions.find(t => t.id === parentId);
    if (!parentTx) return;

    document.getElementById('trans-id').value = ''; 
    document.getElementById('trans-exception-parent').value = parentId;
    document.getElementById('trans-exception-date').value = date;
    document.getElementById('trans-type').value = parentTx.type;
    document.getElementById('trans-amount').value = parentTx.amount.toFixed(2).replace('.', ',');
    document.getElementById('trans-category').value = parentTx.category;
    document.getElementById('trans-date').value = date;
    document.getElementById('trans-desc').value = parentTx.desc;

    lockRecurrenceField('recorrente');
    
    setPaymentChip(parentTx.paymentMethod || '');
    _lastAutoDate = null;
    _clearDraftReturnState();
    _updateDateHint('');

    const scopeContainer = document.getElementById('edit-scope-container');
    if (scopeContainer) scopeContainer.classList.remove('hidden');
    document.getElementById('btn-save').innerText = 'Salvar Alteração';
    showView('form');
    window.scrollTo({ top: 0, behavior: 'smooth' });
};

window.stopRecurrence = function(id, date) {
    const parentId = id.replace('_proj', '');
    if (confirm('Deseja interromper esta repetição a partir deste mês? Todos os lançamentos futuros serão cancelados.')) {
        const parentTx = transactions.find(t => t.id === parentId);
        if (parentTx) {
            parentTx.recurrenceEndDate = date;
            saveData();
            if (typeof FirebaseModule !== 'undefined') FirebaseModule.syncData('transactions', parentTx);
            updateAllViews();
        }
    }
};

window.editTransaction = function(id) {
    const trans = transactions.find(t => t.id === id);
    if (!trans) return;

    document.getElementById('trans-id').value = trans.id;
    document.getElementById('trans-type').value = trans.type;
    document.getElementById('trans-amount').value = trans.amount.toFixed(2).replace('.', ',');
    document.getElementById('trans-category').value = trans.category;
    document.getElementById('trans-date').value = trans.date;
    document.getElementById('trans-desc').value = trans.desc;
    setPaymentChip(trans.paymentMethod || '');
    _lastAutoDate = null;
    _clearDraftReturnState();
    _updateDateHint('');

    const isInstallment = trans.id.includes('_');
    const scopeContainer = document.getElementById('edit-scope-container');

    if (recurrenceSelect) {
        if (isInstallment) {
            lockRecurrenceField('parcelada');
        } else if (trans.isRecurring) {
            lockRecurrenceField('recorrente');
        } else {
            unlockRecurrenceField();
            recurrenceSelect.value = 'unica';
            recurrenceSelect.dispatchEvent(new Event('change'));
        }
    }
    
    if ((trans.isRecurring || isInstallment) && scopeContainer) {
        scopeContainer.classList.remove('hidden');
        
        if (trans.isRecurring) {
            document.getElementById('trans-id').value = ''; 
            document.getElementById('trans-exception-parent').value = trans.id;
            document.getElementById('trans-exception-date').value = trans.date;
        }
    } else if (scopeContainer) {
        scopeContainer.classList.add('hidden');
    }

    document.getElementById('btn-save').innerText = 'Atualizar Lançamento';
    showView('form');
    window.scrollTo({ top: 0, behavior: 'smooth' });
};

// A chamada global init() foi removida daqui para evitar o erro TDZ (Temporal Dead Zone).
// Ela será chamada de forma segura no final do arquivo.

if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
        navigator.serviceWorker.register('./sw.js').catch(err => console.error('❌ Falha Service Worker:', err));
    });
}

// === NOVO MÓDULO DE SINCRONIZAÇÃO (Cards de Pagamento) ===
const SyncModule = (function() {
    const STORAGE_KEY = 'fin_sync_dates';
    let syncDates = JSON.parse(localStorage.getItem(STORAGE_KEY)) || { debito: '', cartao1: '', cartao2: '' };

    function init() {
        updateUI();
        
        // Atacha o evento DIRETAMENTE ao input, evitando conflito de z-index com o card
        document.querySelectorAll('.hidden-sync-date').forEach(input => {
            input.addEventListener('click', function(e) {
                if (typeof this.showPicker === 'function') {
                    try {
                        this.showPicker();
                    } catch (err) {
                        // Fallback natural do navegador
                    }
                }
            });
        });
    }

    function saveDate(method, dateVal) {
        if(!dateVal) return;
        syncDates[method] = dateVal;
        localStorage.setItem(STORAGE_KEY, JSON.stringify(syncDates));
        updateUI();
        
        // Dispara a sincronização com o Firebase
        if (typeof FirebaseModule !== 'undefined') {
            FirebaseModule.syncData('preferences', { id: 'sync_dates', dates: syncDates });
        }
        
        if (typeof showToast === 'function') {
            showToast('Data de atualização salva!');
        }
    }

    function updateUI() {
        ['debito', 'cartao1', 'cartao2'].forEach(method => {
            const displayEl = document.getElementById(`display-date-${method}`);
            const inputEl = document.getElementById(`sync-date-${method}`);
            const cardEl = document.getElementById(`sync-card-${method}`);
            
            if (displayEl && inputEl && cardEl) {
                if (syncDates[method]) {
                    // Converter YYYY-MM-DD para DD/MM
                    const [y, m, d] = syncDates[method].split('-');
                    displayEl.textContent = `Até: ${d}/${m}`;
                    inputEl.value = syncDates[method];
                    cardEl.title = `Atualizado até ${d}/${m}/${y}`;
                } else {
                    displayEl.textContent = 'Pendente';
                    cardEl.title = 'Definir data de atualização';
                }
            }
        });
    }

  // Método para ser chamado após o fetch do Firebase
        function loadFromCloud(cloudDates) {
            if(cloudDates) {
                syncDates = cloudDates;
                localStorage.setItem(STORAGE_KEY, JSON.stringify(syncDates));
                updateUI();
            }
        }

        return { init, saveDate, loadFromCloud };
    })();

// =========================================================================
// INICIALIZAÇÃO SEGURA DA APLICAÇÃO (Resolução do erro SyncModule)
// =========================================================================
// O evento DOMContentLoaded garante que TODO o arquivo (incluindo o SyncModule)
// já foi lido pelo navegador antes de tentarmos disparar a função init()
document.addEventListener('DOMContentLoaded', () => {
    try {
        init();
    } catch (error) {
        console.error('Falha crítica ao inicializar a aplicação:', error);
    }
});
