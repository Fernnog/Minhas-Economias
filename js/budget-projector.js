// ===================================================
// BUDGET PROJECTOR MODULE — Pacing e Alertas (Integrado ao SSOT)
// ===================================================
const BudgetProjectorModule = (function() {
    const STORAGE_KEY = 'fin_projector_config';
    const defaultStart = (typeof window.DEFAULT_CYCLE_START_DAY === 'number') ? window.DEFAULT_CYCLE_START_DAY : 16;
    let _config = JSON.parse(localStorage.getItem(STORAGE_KEY)) || { cycleDay: defaultStart, categories: [] };

    function getProjectorData(category, referenceDate = new Date()) {
        if (!_config.categories.includes(category)) return { isTracked: false };

        const target = window.getActiveCycleTargetMonth(referenceDate, _config.cycleDay);
        const win = window.getFinancialCycleWindow(target.year, target.month, _config.cycleDay, referenceDate);

        return {
            isTracked: true,
            timePct: win.elapsedPct,
            cycleLabel: win.label,
            targetMonth: target.month,
            targetYear: target.year
        };
    }

    function openConfig() {
        document.getElementById('projector-cycle-day').value = _config.cycleDay;
        const budgets = JSON.parse(localStorage.getItem('fin_budgets')) || [];
        const container = document.getElementById('projector-cat-list');

        container.innerHTML = budgets.map(b => `
            <label class="projector-cat-item">
                <input type="checkbox" value="${window.escapeHtml ? window.escapeHtml(b.category) : b.category}" ${_config.categories.includes(b.category) ? 'checked' : ''}>
                <span style="font-weight: 600;">${window.escapeHtml ? window.escapeHtml(b.category) : b.category}</span>
                <span style="margin-left: auto; font-size: 0.8rem; color: var(--text-light);">Lim: R$ ${b.amount.toFixed(2)}</span>
            </label>
        `).join('');

        document.getElementById('projector-dialog').showModal();
    }

    function saveConfig() {
        let day = parseInt(document.getElementById('projector-cycle-day').value, 10) || defaultStart;
        day = Math.max(1, Math.min(day, 28));
        const checkboxes = document.querySelectorAll('#projector-cat-list input[type="checkbox"]:checked');
        const cats = Array.from(checkboxes).map(cb => cb.value);
        
        _config = { cycleDay: day, categories: cats };
        localStorage.setItem(STORAGE_KEY, JSON.stringify(_config));
        
        if (typeof FirebaseModule !== 'undefined') {
            FirebaseModule.syncData('preferences', { id: 'projector', data: _config });
        }
        
        document.getElementById('projector-dialog').close();
        ToastModule.show('Projetor atualizado com sucesso!', 'success');
        if (typeof updateAllViews === 'function') updateAllViews(); // Força atualização visual
    }

    // Mantido vazio para não quebrar chamadas antigas se existirem
    function checkAndNotify() {} 

    return { openConfig, saveConfig, checkAndNotify, getProjectorData };
})();
