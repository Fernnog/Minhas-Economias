// ============================================================
// ARQUIVO: js/category-manager.js
// Central de Gerenciamento de Categorias
// Deve ser carregado ANTES de budget.js e script.js no HTML
// ============================================================

const CategoryManager = (function () {

    const STORAGE_KEY = 'fin_categories';
    const PROTECTED   = ['Sem Categoria', 'A revisar'];

    // ----------------------------------------------------------
    // 1. LEITURA E ESCRITA (Fonte da Verdade)
    // ----------------------------------------------------------

    function _ensureProtected(list) {
        const set = new Set(list);
        PROTECTED.forEach(p => set.add(p));
        return Array.from(set);
    }

    function _load() {
        try {
            const raw    = localStorage.getItem(STORAGE_KEY);
            const parsed = JSON.parse(raw);
            return Array.isArray(parsed) ? _ensureProtected(parsed) : _getDefaults();
        } catch {
            return _getDefaults();
        }
    }

    function _getDefaults() {
        return ['Alimentação', 'Moradia', 'Transporte', 'Salário', 'Lazer', 'A revisar', 'Sem Categoria'];
    }

    function _persist(newList) {
        // Garante que as categorias protegidas sempre existem
        newList = _ensureProtected(newList);

        // Ordena alfabeticamente, mantendo 'A revisar' e 'Sem Categoria' sempre no fim
        newList.sort((a, b) => {
            if (a === b) return 0;
            if (a === 'Sem Categoria') return 1;
            if (b === 'Sem Categoria') return -1;
            if (a === 'A revisar') return 1;
            if (b === 'A revisar') return -1;
            return a.localeCompare(b, 'pt-BR');
        });

        // Atualiza a variável global usada pelo restante da aplicação
        categories.length = 0;
        newList.forEach(c => categories.push(c));

        localStorage.setItem(STORAGE_KEY, JSON.stringify(categories));

        // Propaga a mudança para todos os módulos
        _notifyAll();
    }

    // ----------------------------------------------------------
    // 2. NOTIFICAÇÃO DOS MÓDULOS (O Quadro de Avisos Central)
    // ----------------------------------------------------------

    function _notifyAll() {
        if (typeof updateCategorySelect === 'function') {
            updateCategorySelect();
        }
        if (typeof BudgetModule !== 'undefined') {
            BudgetModule.updateCategoryOptions();
        }
        _renderList();
    }

    // ----------------------------------------------------------
    // 3. OPERAÇÕES CRUD
    // ----------------------------------------------------------

    function add(name, parentId = '') {
        if (!name || !name.trim()) {
            showToast('Digite um nome para a subcategoria.');
            return false;
        }
        const normalized = name.trim();
        if (categories.map(c => c.toLowerCase()).includes(normalized.toLowerCase())) {
            showToast('Já existe uma subcategoria com esse nome.');
            return false;
        }

        // Atualiza a hierarquia ANTES de _persist/_notifyAll para reflexo imediato nos selects e na lista
        if (parentId && typeof CategoryGroups !== 'undefined') {
            CategoryGroups.addSubcategory(parentId, normalized);
        }

        const newList = [...categories, normalized];
        _persist(newList);

        if (typeof FirebaseModule !== 'undefined') {
            FirebaseModule.syncData('categories', { id: normalized, name: normalized, parentId: parentId });
        }

        // Hook desacoplado para pré-selecionar a subcategoria se houver rascunho de lançamento aberto
        if (typeof window.onSubcategoryCreated === 'function') {
            window.onSubcategoryCreated(normalized);
        }

        showToast(`Subcategoria "${normalized}" criada com sucesso!`);
        return true;
    }

    function _edit(originalName, newName, parentId = '') {
        if (!newName || !newName.trim()) {
            showToast('O nome não pode ser vazio.');
            return false;
        }
        const trimmed = newName.trim();

        if (PROTECTED.includes(originalName)) {
            showToast(`A subcategoria "${originalName}" é protegida e não pode ser renomeada.`);
            return false;
        }
        if (
            trimmed.toLowerCase() !== originalName.toLowerCase() &&
            categories.map(c => c.toLowerCase()).includes(trimmed.toLowerCase())
        ) {
            showToast('Já existe uma subcategoria com esse nome.');
            return false;
        }

        if (typeof CategoryGroups !== 'undefined') {
            CategoryGroups.removeSubcategory(originalName);
            if (parentId) {
                CategoryGroups.addSubcategory(parentId, trimmed);
            }
        }

        const newList = categories.map(c => (c === originalName ? trimmed : c));
        _persist(newList);

        if (typeof FirebaseModule !== 'undefined') {
            FirebaseModule.deleteData('categories', originalName);
            FirebaseModule.syncData('categories', { id: trimmed, name: trimmed, parentId: parentId });
        }

        showToast('Subcategoria atualizada com sucesso!');
        return true;
    }

    function remove(name) {
        if (PROTECTED.includes(name)) {
            showToast(`A subcategoria "${name}" é protegida e não pode ser excluída.`);
            return;
        }
        if (!confirm(`Excluir a subcategoria "${name}"?\n\nOs lançamentos existentes com esta categoria não serão afetados.`)) return;

        if (typeof CategoryGroups !== 'undefined') {
            CategoryGroups.removeSubcategory(name);
        }

        const newList = categories.filter(c => c !== name);
        _persist(newList);

        if (typeof FirebaseModule !== 'undefined') {
            FirebaseModule.deleteData('categories', name);
        }

        showToast(`Subcategoria "${name}" excluída.`);
    }

    // ----------------------------------------------------------
    // 4. ESTADO DA UI (Modo: Adicionar vs. Editar)
    // ----------------------------------------------------------

    function _setAddMode() {
        const input        = document.getElementById('new-category-input');
        const btnSave      = document.getElementById('btn-save-category');
        const btnCancel    = document.getElementById('btn-cancel-category-edit');
        const hiddenField  = document.getElementById('category-edit-original');
        const parentSelect = document.getElementById('category-manager-parent');

        if (input)        { input.value = ''; input.placeholder = 'Nova subcategoria (Ex: Aluguel, Remédios...)'; }
        if (btnSave)      { btnSave.textContent = 'Adicionar'; }
        if (btnCancel)    { btnCancel.classList.add('hidden'); }
        if (hiddenField)  { hiddenField.value = ''; }
        
        // CORREÇÃO: Limpa o seletor de grupo ao voltar pro modo Adicionar
        if (parentSelect) { parentSelect.value = ''; }

        document.querySelectorAll('#category-list li.is-editing')
            .forEach(li => li.classList.remove('is-editing'));
    }

    function startEdit(name) {
        const input        = document.getElementById('new-category-input');
        const btnSave      = document.getElementById('btn-save-category');
        const btnCancel    = document.getElementById('btn-cancel-category-edit');
        const hiddenField  = document.getElementById('category-edit-original');
        const panel        = document.getElementById('category-manager-panel');
        const parentSelect = document.getElementById('category-manager-parent');

        if (hiddenField) hiddenField.value = name;
        if (input)       { input.value = name; input.focus(); }
        if (btnSave)     { btnSave.textContent = 'Salvar Alteração'; }
        if (btnCancel)   { btnCancel.classList.remove('hidden'); }
        if (panel)       { panel.setAttribute('open', ''); }

        // CORREÇÃO: Descobre quem é o grupo pai atual e preenche o <select>
        if (parentSelect && typeof CategoryGroups !== 'undefined') {
            const currentParent = CategoryGroups.getParentOf(name);
            parentSelect.value = currentParent ? currentParent.id : '';
        }

        document.querySelectorAll('#category-list li').forEach(li => {
            li.classList.toggle('is-editing', li.dataset.cat === name);
        });

        window.scrollTo({ top: panel ? panel.offsetTop - 20 : 0, behavior: 'smooth' });
    }

    // ----------------------------------------------------------
    // 5. RENDERIZAÇÃO DA LISTA
    // ----------------------------------------------------------

    function _renderList() {
        const ul = document.getElementById('category-list');
        if (!ul) return;

        if (categories.length === 0) {
            ul.innerHTML = '<li style="justify-content:center; color: var(--text-light); font-size:0.875rem;">Nenhuma categoria cadastrada.</li>';
            return;
        }

        const esc = (s) => (typeof window.escapeHtml === 'function' ? window.escapeHtml(s) : String(s ?? ''));

        ul.innerHTML = categories.map(cat => {
            const isProtected = PROTECTED.includes(cat);
            const safeCat = esc(cat);
            const parentName = (!isProtected && typeof CategoryGroups !== 'undefined')
                ? CategoryGroups.getParentOf(cat)?.name
                : null;
            const parentBadge = parentName
                ? `<span class="cat-parent-badge">${esc(parentName)}</span>`
                : '';

            return `
                <li data-cat="${safeCat}">
                    <span class="cat-name">
                        <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="var(--text-light)"
                             stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                            <path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"></path>
                            <line x1="7" y1="7" x2="7.01" y2="7"></line>
                        </svg>
                        ${safeCat}
                        ${parentBadge}
                        ${isProtected ? '<span class="cat-protected-badge">protegida</span>' : ''}
                    </span>
                    <div class="cat-actions">
                        ${!isProtected ? `
                        <button onclick="CategoryManager.startEdit(this.closest('li').dataset.cat)" title="Editar subcategoria e grupo">
                            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor"
                                 stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                                <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path>
                                <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path>
                            </svg>
                        </button>
                        <button class="btn-delete" onclick="CategoryManager.remove(this.closest('li').dataset.cat)" title="Excluir subcategoria">
                            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="var(--danger)"
                                 stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                                <polyline points="3 6 5 6 21 6"></polyline>
                                <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path>
                            </svg>
                        </button>
                        ` : ''}
                    </div>
                </li>
            `;
        }).join('');
    }

    // ----------------------------------------------------------
    // 6. INICIALIZAÇÃO
    // ----------------------------------------------------------

    function init() {
        const saved = _load();
        categories.length = 0;
        saved.forEach(c => categories.push(c));

        const btnSave = document.getElementById('btn-save-category');
        if (btnSave) {
            const newBtn = btnSave.cloneNode(true);
            btnSave.parentNode.replaceChild(newBtn, btnSave);
            newBtn.addEventListener('click', () => {
                const input        = document.getElementById('new-category-input');
                const hiddenField  = document.getElementById('category-edit-original');
                const parentSelect = document.getElementById('category-manager-parent');
                
                const originalName = hiddenField ? hiddenField.value : '';
                const inputValue   = input ? input.value.trim() : '';
                const parentId     = parentSelect ? parentSelect.value : '';

                let success = false;
                if (originalName) {
                    // CORREÇÃO: Agora passamos o parentId para atualizar o grupo na edição
                    success = _edit(originalName, inputValue, parentId);
                } else {
                    success = add(inputValue, parentId);
                }
                if (success) {
                    _setAddMode();
                }
            });
        }

        const btnCancel = document.getElementById('btn-cancel-category-edit');
        if (btnCancel) {
            const newCancel = btnCancel.cloneNode(true);
            btnCancel.parentNode.replaceChild(newCancel, btnCancel);
            newCancel.addEventListener('click', () => _setAddMode());
        }

        const input = document.getElementById('new-category-input');
        if (input) {
            input.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    document.getElementById('btn-save-category')?.click();
                }
            });
        }

        _renderList();
    }

    // ----------------------------------------------------------
    // 7. EXPORTAÇÃO DE CATEGORIAS E REGRAS PARA ASSISTENTE (.md)
    // ----------------------------------------------------------

    function getAllCategoriesMarkdown() {
        const lines = [];
        const assigned = new Set();

        lines.push('> **IMPORTANTE:** No campo `"categoria"` do JSON, use SEMPRE o nome exato de uma **Subcategoria** listada abaixo (nunca o nome do grupo entre colchetes, a menos que ele também exista como subcategoria).');
        lines.push('');

        if (typeof CategoryGroups !== 'undefined') {
            const groups = CategoryGroups.getGroups();
            groups.forEach(g => {
                const subs = g.subcategories
                    .filter(s => categories.includes(s))
                    .sort((a, b) => a.localeCompare(b, 'pt-BR'));
                if (subs.length > 0) {
                    lines.push(`- [Grupo: ${g.name}]`);
                    subs.forEach(s => {
                        lines.push(`  - ${s}`);
                        assigned.add(s);
                    });
                }
            });
        }

        const ungrouped = categories
            .filter(c => !assigned.has(c) && !PROTECTED.includes(c))
            .sort((a, b) => a.localeCompare(b, 'pt-BR'));

        if (ungrouped.length > 0) {
            lines.push('- [Grupo: Outros]');
            ungrouped.forEach(c => lines.push(`  - ${c}`));
        }

        lines.push('- [Fallback protegido]');
        lines.push('  - A revisar');
        lines.push('  - Sem Categoria');
        return lines.join('\n');
    }

    async function copyRulesForAssistant() {
        const catsBlock = getAllCategoriesMarkdown();
        const cycleStart = typeof window.getConfiguredCycleStartDay === 'function'
            ? window.getConfiguredCycleStartDay()
            : (window.DEFAULT_CYCLE_START_DAY || 16);
        const cycleRuleLine = cycleStart === 1
            ? `- **Dia de virada padrão**: dia **1** (ciclo civil — sem virada antecipada de mês), com controle manual na tela de prévia caso precise ajustar.`
            : `- **Dia de virada padrão**: dia **${cycleStart}** (compras a partir do dia ${cycleStart} entram na fatura do mês seguinte; compras anteriores ficam na fatura do mês atual), com controle manual na tela de prévia caso precise ajustar.`;
        const mdText = `# Regras da minha página de orçamento

## 1. Categorias exatas da página (valores aceitos no campo \`categoria\` do JSON)

${catsBlock}

## 2. Tipos de lançamento

- despesa
- receita

## 3. Apelidos de contas e cartões (valores para o campo \`conta\` do JSON)

- CEF (ou \`Cartão CAIXA\` — crédito, vencimento dia 25)
- Passaí (crédito, vencimento dia 24)
- Débito (ou \`Débito CAIXA\` / \`Pix\` — mantém data real)

## 4. Regra de compra parcelada

Resposta: A página lança parcela a parcela (\`Descrição (1/N)\`, \`(2/N)\`...). O Jarvis envia \`valorCentavos\` com o valor TOTAL da compra e \`parcelas\` (inteiro de 2 a 72). A página divide em centavos exatos e projeta as parcelas mês a mês a partir da data da fatura da 1ª parcela.

## 5. Data que vale no lançamento

Resposta: O Jarvis deve exportar sempre a **data real da compra** (\`AAAA-MM-DD\`, vinda do SMS). A página faz a conversão automática para despesas de cartão:
- **CEF**: vence dia **25**.
- **Passaí**: vence dia **24**.
${cycleRuleLine}
- **Débito e Receitas**: permanecem na data real.

## 6. Status usados

- No JSON exportado: \`aprovado\`.
- Na página: controle visual de conferência bancária (Conferido / Pendente).

## 7. Regras de descrição e categoria automática

- Categorias não reconhecidas na importação caem em \`A revisar\` (nunca são criadas novas categorias sozinhas).`;

        try {
            if (!navigator.clipboard || !navigator.clipboard.writeText) {
                throw new Error('clipboard_unavailable');
            }
            await navigator.clipboard.writeText(mdText);
            if (typeof showToast === 'function') {
                showToast('Categorias e regras copiadas para a área de transferência!');
            }
        } catch {
            // Fallback seguro multilinha (substitui prompt())
            const dlg = document.getElementById('copy-fallback-dialog');
            const ta = document.getElementById('copy-fallback-textarea');
            if (dlg && ta) {
                ta.value = mdText;
                dlg.showModal();
                ta.select();
            }
        }
        return mdText;
    }

    return { init, add, remove, startEdit, getAllCategoriesMarkdown, copyRulesForAssistant };

})();