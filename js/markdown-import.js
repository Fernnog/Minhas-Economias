// ===================================================
// MARKDOWN IMPORT MODULE v2 — Ponte Revisável (.md -> Firebase)
// Arquitetura: IDs determinísticos, checagem O(M) na nuvem,
// escrita em lote (syncBatch) e atualização cirúrgica de DOM.
// ===================================================

const MarkdownImportModule = (function () {
    const MAX_INSTALLMENTS = 72;
    const MAX_CENTAVOS = 10000000000; // R$ 100.000.000,00 (teto de sanidade)
    const UNSELECTED_ACCOUNT = '__unselected__';
    let _parsedState = null;

    const _esc = (s) => (typeof window.escapeHtml === 'function' ? window.escapeHtml(s) : String(s ?? ''));
    const _fmt = (v) => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

    function _isValidIsoDate(dateStr) {
        if (typeof dateStr !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return false;
        const [y, m, d] = dateStr.split('-').map(Number);
        const dt = new Date(y, m - 1, d);
        return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
    }

    // Hash FNV-1a de 32 bits para evitar colisão em IDs determinísticos
    function _fnv1aHex(str) {
        let h = 0x811c9dc5;
        for (let i = 0; i < str.length; i++) {
            h ^= str.charCodeAt(i);
            h = Math.imul(h, 0x01000193);
        }
        return (h >>> 0).toString(16).padStart(8, '0');
    }

    // ID determinístico SEM underscores ('_') e SEM barras ('/') para compatibilidade com parcelas e Firestore
    function _buildBaseId(uid) {
        const trimmed = String(uid).trim();
        const clean = trimmed.replace(/[^a-zA-Z0-9-]/g, '-').replace(/-+/g, '-').replace(/^-+|-+$/g, '').slice(0, 36) || 'item';
        return `imp-${clean}-${_fnv1aHex(trimmed)}`;
    }

    function _extractJsonBlock(markdownText) {
        const match = markdownText.match(/```json\s*([\s\S]*?)\s*```/i);
        if (!match) {
            throw new Error('O conteúdo não possui um bloco de dados ```json válido.');
        }
        let parsed;
        try {
            parsed = JSON.parse(match[1]);
        } catch {
            throw new Error('O bloco JSON encontrado está malformado e não pôde ser interpretado.');
        }
        if (!Array.isArray(parsed)) {
            throw new Error('O bloco JSON deve conter um array (lista) de lançamentos.');
        }
        if (parsed.length === 0) {
            throw new Error('O bloco JSON está vazio (nenhum lançamento encontrado).');
        }
        return parsed;
    }

    function _mapCategory(rawCat) {
        const fallback = (categories || []).includes('A revisar') ? 'A revisar' : 'Sem Categoria';
        if (!rawCat || typeof rawCat !== 'string') return { mapped: fallback, exact: false };
        const clean = rawCat.trim().toLowerCase();
        const found = (categories || []).find(c => c.toLowerCase() === clean);
        if (found) return { mapped: found, exact: true };
        return { mapped: fallback, exact: false };
    }

    // Precedência corrigida: Débito/Pix SEMPRE testados ANTES de "caixa"
    function _mapAccount(rawConta) {
        if (!rawConta || typeof rawConta !== 'string' || !rawConta.trim()) {
            return { mapped: '', exact: false };
        }
        const clean = rawConta.trim().toLowerCase();

        if (clean.includes('débito') || clean.includes('debito') || clean.includes('pix') || clean.includes('conta corrente')) {
            return { mapped: 'debito', exact: true };
        }
        if (clean.includes('passa') || clean === 'cartao1') {
            return { mapped: 'cartao1', exact: true };
        }
        if (clean.includes('cef') || clean.includes('caixa') || clean === 'cartao2') {
            return { mapped: 'cartao2', exact: true };
        }
        return { mapped: '', exact: false };
    }

    function _getRuleControls() {
        const applyEl = document.getElementById('md-apply-invoice-rule');
        const cutoffEl = document.getElementById('md-cutoff-day');
        const applyInvoiceRule = applyEl ? applyEl.checked : true;
        const defaultStart = typeof window.getConfiguredCycleStartDay === 'function'
            ? window.getConfiguredCycleStartDay()
            : (window.DEFAULT_CYCLE_START_DAY || 16);
        let cycleStartDay = parseInt(cutoffEl ? cutoffEl.value : String(defaultStart), 10);
        if (isNaN(cycleStartDay) || cycleStartDay < 1 || cycleStartDay > 28) cycleStartDay = defaultStart;
        return { applyInvoiceRule, cycleStartDay };
    }

    function _validateItem(item) {
        const errors = [];
        if (!item || typeof item !== 'object') {
            return ['Registro não é um objeto válido.'];
        }
        if (!item.uid || typeof item.uid !== 'string' || !item.uid.trim()) {
            errors.push('Campo "uid" ausente ou inválido.');
        }
        if (!_isValidIsoDate(item.data)) {
            errors.push(`Data inválida ("${item.data ?? ''}"). Esperado AAAA-MM-DD.`);
        }
        if (!Number.isSafeInteger(item.valorCentavos) || item.valorCentavos <= 0 || item.valorCentavos > MAX_CENTAVOS) {
            errors.push('Campo "valorCentavos" deve ser um inteiro positivo dentro de limites válidos.');
        }
        if (item.tipo !== 'despesa' && item.tipo !== 'receita') {
            errors.push(`Tipo desconhecido ("${item.tipo ?? ''}"). Use "despesa" ou "receita".`);
        }
        if (!item.descricao || typeof item.descricao !== 'string' || !item.descricao.trim()) {
            errors.push('Descrição vazia.');
        }
        if (item.status !== undefined && item.status !== 'aprovado') {
            errors.push(`Status "${item.status}" não está aprovado para importação.`);
        }
        if (item.parcelas !== null && item.parcelas !== undefined) {
            if (!Number.isInteger(item.parcelas) || item.parcelas < 1 || item.parcelas > MAX_INSTALLMENTS) {
                errors.push(`Campo "parcelas" deve ser null ou inteiro entre 1 e ${MAX_INSTALLMENTS}.`);
            }
        }
        return errors;
    }

    function _normalizeTokens(text) {
        return String(text || '')
            .toLowerCase()
            .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
            .split(/[^a-z0-9]+/)
            .filter(w => w.length >= 3);
    }

    function _isoDateDiffDays(isoA, isoB) {
        const [ya, ma, da] = isoA.split('-').map(Number);
        const [yb, mb, db] = isoB.split('-').map(Number);
        const utcA = Date.UTC(ya, ma - 1, da);
        const utcB = Date.UTC(yb, mb - 1, db);
        return Math.abs((utcA - utcB) / 86400000);
    }

    /**
     * Heurística não-bloqueante para detectar lançamentos manuais ou recorrentes equivalentes.
     * Considera o colapso de datas de cartão (dia 24/25) e aplica janela de ±2 dias para débito.
     */
    function _findSuspectedDuplicate(item) {
        if (!item.accountMatched || !_isValidIsoDate(item.finalDate)) return null;

        const expectedAmount = item.parcelas && item.parcelas > 1
            ? Math.floor(item.valorCentavos / item.parcelas) / 100
            : item.valorCentavos / 100;

        const [fy, fm] = item.finalDate.split('-').map(Number);
        const targetMonthStr = item.finalDate.slice(0, 7);
        const itemTokens = _normalizeTokens(item.descricao);
        const isCard = item.mappedPayment === 'cartao1' || item.mappedPayment === 'cartao2';

        let softMatch = null;
        for (const t of (transactions || [])) {
            if (!t || typeof t.date !== 'string') continue;
            if (t.importUid === item.uid) continue; // já tratado como duplicidade exata
            if (t.type !== item.tipo) continue;
            if (Math.abs((t.amount || 0) - expectedAmount) > 0.02) continue;
            if ((t.paymentMethod || '') !== (item.mappedPayment || '')) continue;

            const activeInTargetMonth = typeof window.isTransactionActiveInMonth === 'function'
                ? window.isTransactionActiveInMonth(t, fy, fm - 1)
                : t.date.slice(0, 7) === targetMonthStr;

            if (!activeInTargetMonth) continue;

            if (!isCard) {
                const isOriginMonth = t.date.slice(0, 7) === targetMonthStr;
                const effectiveDate = isOriginMonth ? t.date : `${targetMonthStr}-${t.date.slice(8, 10)}`;
                if (_isValidIsoDate(effectiveDate) && _isoDateDiffDays(effectiveDate, item.finalDate) > 2) {
                    continue;
                }
            }

            const tDesc = t.desc || '';
            const tTokens = _normalizeTokens(tDesc);
            const hasWordOverlap = itemTokens.some(w => tTokens.includes(w));
            if (hasWordOverlap) {
                return `Possível duplicado com "${tDesc}"`;
            }
            if (!softMatch) {
                softMatch = isCard
                    ? `Mesmo valor/conta já existe nesta fatura ("${tDesc}")`
                    : `Mesmo valor/conta em data próxima ("${tDesc}")`;
            }
        }
        return softMatch;
    }

    function _initListenersOnce() {
        const fileInput = document.getElementById('md-import-file');
        if (fileInput && !fileInput.dataset.bound) {
            fileInput.dataset.bound = '1';
            fileInput.addEventListener('change', (e) => {
                const file = e.target.files[0];
                if (!file) return;
                const hint = document.getElementById('md-import-filename');
                if (hint) hint.textContent = file.name;

                const reader = new FileReader();
                reader.onload = (ev) => {
                    const ta = document.getElementById('md-import-textarea');
                    if (ta) ta.value = ev.target.result || '';
                };
                reader.readAsText(file, 'UTF-8');
            });
        }

        const dlg = document.getElementById('md-import-dialog');
        if (dlg && !dlg.dataset.cancelBound) {
            dlg.dataset.cancelBound = '1';
            dlg.addEventListener('cancel', (e) => {
                const inPreview = !document.getElementById('md-import-step-preview')?.classList.contains('hidden');
                if (inPreview && _parsedState && !confirm('Descartar a revisão atual e fechar a importação?')) {
                    e.preventDefault();
                }
            });
        }
    }

    function open() {
        _initListenersOnce();
        _parsedState = null;
        backToInput();
        const ta = document.getElementById('md-import-textarea');
        const fileInput = document.getElementById('md-import-file');
        const hint = document.getElementById('md-import-filename');
        const err = document.getElementById('md-import-error');
        const applyEl = document.getElementById('md-apply-invoice-rule');
        const cutoffEl = document.getElementById('md-cutoff-day');

        if (ta) ta.value = '';
        if (fileInput) fileInput.value = '';
        if (hint) hint.textContent = 'Nenhum arquivo selecionado';
        if (err) { err.classList.add('hidden'); err.textContent = ''; }
        if (applyEl) applyEl.checked = true;
        if (cutoffEl) {
            cutoffEl.value = typeof window.getConfiguredCycleStartDay === 'function'
                ? window.getConfiguredCycleStartDay()
                : (window.DEFAULT_CYCLE_START_DAY || 16);
        }

        document.getElementById('md-import-dialog')?.showModal();
    }

    function requestClose() {
        const inPreview = !document.getElementById('md-import-step-preview')?.classList.contains('hidden');
        if (inPreview && _parsedState && !confirm('Descartar a revisão atual e fechar a importação?')) {
            return;
        }
        close();
    }

    function close() {
        document.getElementById('md-import-dialog')?.close();
    }

    function backToInput() {
        document.getElementById('md-import-step-input')?.classList.remove('hidden');
        document.getElementById('md-import-step-preview')?.classList.add('hidden');
        document.getElementById('md-import-step-result')?.classList.add('hidden');
        document.getElementById('md-import-commit-error')?.classList.add('hidden');
    }

    async function parseAndPreview() {
        const text = document.getElementById('md-import-textarea')?.value || '';
        const errBox = document.getElementById('md-import-error');
        const btnParse = document.getElementById('btn-parse-md');
        if (errBox) { errBox.classList.add('hidden'); errBox.textContent = ''; }

        let rawArray;
        try {
            rawArray = _extractJsonBlock(text);
        } catch (e) {
            if (errBox) {
                errBox.textContent = e.message;
                errBox.classList.remove('hidden');
            }
            return;
        }

        if (btnParse) { btnParse.disabled = true; btnParse.textContent = 'Verificando duplicidades...'; }

        try {
            const existingLocalUids = new Set((transactions || []).map(t => t.importUid).filter(Boolean));
            const seenInFile = new Set();
            const { applyInvoiceRule, cycleStartDay } = _getRuleControls();

            const validItems = [];
            const invalidItems = [];

            rawArray.forEach((raw, idx) => {
                const errs = _validateItem(raw);
                if (errs.length > 0) {
                    invalidItems.push({
                        index: idx + 1,
                        label: (raw && raw.descricao) ? raw.descricao : `Item #${idx + 1}`,
                        reasons: errs
                    });
                    return;
                }

                const uid = raw.uid.trim();
                const baseId = _buildBaseId(uid);
                const parcelas = raw.parcelas && raw.parcelas > 1 ? raw.parcelas : null;
                const primaryDocId = parcelas ? `${baseId}_0` : baseId;

                const isDupInFile = seenInFile.has(uid);
                seenInFile.add(uid);
                const isDupLocal = existingLocalUids.has(uid);

                const catMap = _mapCategory(raw.categoria);
                const accMap = _mapAccount(raw.conta);
                const finalDate = window.calculateInvoiceDate(raw.data, accMap.mapped, raw.tipo, { applyInvoiceRule, cycleStartDay });

                const itemObj = {
                    uid,
                    baseId,
                    primaryDocId,
                    rawDate: raw.data,
                    finalDate,
                    manualDateOverride: false,
                    descricao: raw.descricao.trim(),
                    valorCentavos: raw.valorCentavos,
                    tipo: raw.tipo,
                    parcelas,
                    origem: raw.origem || 'sms',
                    observacao: raw.observacao || '',
                    rawCategoria: raw.categoria || '',
                    rawConta: raw.conta || '',
                    mappedCategory: catMap.mapped,
                    categoryMatched: catMap.exact,
                    mappedPayment: accMap.mapped,
                    accountMatched: accMap.exact,
                    isDuplicate: isDupInFile || isDupLocal,
                    dupReason: isDupInFile ? 'Repetido neste arquivo' : (isDupLocal ? 'Já importado' : ''),
                    suspectedDup: null,
                    selected: false
                };

                validItems.push(itemObj);
            });

            // Verificação direcionada O(M) na nuvem para prevenir duplicidade multi-dispositivo
            if (typeof FirebaseModule !== 'undefined' && typeof FirebaseModule.checkDocsExist === 'function') {
                const candidateIds = validItems.filter(i => !i.isDuplicate).map(i => i.primaryDocId);
                const cloudExisting = await FirebaseModule.checkDocsExist('transactions', candidateIds);
                validItems.forEach(item => {
                    if (!item.isDuplicate && cloudExisting.has(item.primaryDocId)) {
                        item.isDuplicate = true;
                        item.dupReason = 'Já existe no Firebase (outro dispositivo)';
                    }
                });
            }

            // Finaliza seleção inicial e heurística suave
            validItems.forEach(item => {
                if (!item.isDuplicate) {
                    item.suspectedDup = _findSuspectedDuplicate(item);
                    // Conta desconhecida não vem selecionada silenciosamente sem escolha
                    item.selected = item.accountMatched;
                }
            });

            _parsedState = { validItems, invalidItems };
            _renderPreviewList();
            _renderPreviewSummary();

            document.getElementById('md-import-step-input')?.classList.add('hidden');
            document.getElementById('md-import-step-preview')?.classList.remove('hidden');
        } finally {
            if (btnParse) { btnParse.disabled = false; btnParse.textContent = 'Analisar e Gerar Prévia'; }
        }
    }

    // Atualiza APENAS o resumo, pílulas de categoria e botão confirmar (O(1) sem destruir lista nem foco)
    function _renderPreviewSummary() {
        if (!_parsedState) return;
        const { validItems, invalidItems } = _parsedState;

        const selectedItems = validItems.filter(i => i.selected && !i.isDuplicate);
        const rawDates = selectedItems.map(i => i.rawDate).sort();
        const periodLabel = rawDates.length > 0
            ? `${rawDates[0].split('-').reverse().join('/')} a ${rawDates[rawDates.length - 1].split('-').reverse().join('/')}`
            : '—';

        const totalDespesas = selectedItems
            .filter(i => i.tipo === 'despesa')
            .reduce((s, i) => s + (i.valorCentavos / 100), 0);
        const totalReceitas = selectedItems
            .filter(i => i.tipo === 'receita')
            .reduce((s, i) => s + (i.valorCentavos / 100), 0);

        const byCategory = {};
        selectedItems.forEach(i => {
            const key = `${i.tipo}|${i.mappedCategory}`;
            byCategory[key] = (byCategory[key] || 0) + (i.valorCentavos / 100);
        });

        const summaryEl = document.getElementById('md-preview-summary');
        if (summaryEl) {
            summaryEl.innerHTML = `
                <div class="md-stat-box"><small>Selecionados</small><strong>${selectedItems.length} de ${validItems.length}</strong></div>
                <div class="md-stat-box"><small>Período (Compras)</small><strong>${periodLabel}</strong></div>
                <div class="md-stat-box"><small>Despesas</small><strong class="despesa">${_fmt(totalDespesas)}</strong></div>
                <div class="md-stat-box"><small>Receitas</small><strong class="receita">${_fmt(totalReceitas)}</strong></div>
            `;
        }

        const catSummaryEl = document.getElementById('md-preview-categories');
        if (catSummaryEl) {
            catSummaryEl.innerHTML = Object.entries(byCategory)
                .sort((a, b) => b[1] - a[1])
                .map(([key, val]) => {
                    const [tipo, cat] = key.split('|');
                    const sign = tipo === 'receita' ? '+' : '−';
                    const cls = tipo === 'receita' ? 'is-income' : 'is-expense';
                    return `<span class="md-cat-pill ${cls}">${_esc(cat)}: ${sign} ${_fmt(val)}</span>`;
                })
                .join('');
        }

        const errEl = document.getElementById('md-preview-errors');
        if (errEl) {
            if (invalidItems.length > 0) {
                errEl.classList.remove('hidden');
                errEl.innerHTML = `
                    <strong>${invalidItems.length} lançamento(s) com erro (não serão importados):</strong>
                    <ul>
                        ${invalidItems.map(e => `<li><strong>#${e.index} (${_esc(e.label)}):</strong> ${_esc(e.reasons.join(' '))}</li>`).join('')}
                    </ul>
                `;
            } else {
                errEl.classList.add('hidden');
                errEl.innerHTML = '';
            }
        }

        const unresolvedAccountCount = selectedItems.filter(i => !i.accountMatched).length;
        const btnConfirm = document.getElementById('btn-confirm-md-import');
        if (btnConfirm) {
            btnConfirm.disabled = selectedItems.length === 0 || unresolvedAccountCount > 0;
            btnConfirm.textContent = unresolvedAccountCount > 0
                ? `Escolha a conta nos ${unresolvedAccountCount} item(ns) pendente(s)`
                : 'Confirmar e Gravar no Firebase';
        }
    }

    // Monta a lista de cards UMA vez (atualizações posteriores são cirúrgicas)
    function _renderPreviewList() {
        if (!_parsedState) return;
        const { validItems } = _parsedState;
        const listEl = document.getElementById('md-preview-list');
        if (!listEl) return;

        const catOptions = (categories || []).map(c => `<option value="${_esc(c)}">${_esc(c)}</option>`).join('');
        const payOptions = `<option value="${UNSELECTED_ACCOUNT}">— Escolher conta —</option>` +
            (window.PAYMENT_CYCLE || ['cartao2', 'cartao1', 'debito', ''])
                .map(k => `<option value="${k}">${_esc(window.PAYMENT_CONFIG[k].label)}</option>`).join('');

        listEl.innerHTML = validItems.map((item, idx) => {
            const amountFmt = _fmt(item.valorCentavos / 100);
            const parcelasBadge = item.parcelas ? ` (${item.parcelas}x)` : '';
            const rawDateBr = item.rawDate.split('-').reverse().join('/');
            const catHint = item.categoryMatched ? '' : ` (origem: "${_esc(item.rawCategoria)}")`;
            const accHint = item.accountMatched ? '' : ` — escolher (origem: "${_esc(item.rawConta)}")`;
            const stateClass = item.isDuplicate
                ? 'is-duplicate'
                : (!item.accountMatched ? 'needs-account' : (!item.categoryMatched ? 'needs-review' : ''));

            return `
                <div class="md-preview-item ${stateClass}" id="md-card-${idx}">
                    <div class="md-item-top">
                        <label class="md-item-check-wrap">
                            <input type="checkbox"
                                   id="md-chk-${idx}"
                                   ${item.selected ? 'checked' : ''}
                                   ${item.isDuplicate ? 'disabled' : ''}
                                   onchange="MarkdownImportModule.toggleItem(${idx}, this.checked)">
                            <div>
                                <strong>${_esc(item.descricao)}${parcelasBadge}</strong>
                                <div style="font-size:0.78rem; color:var(--text-light);">
                                    Compra: ${rawDateBr} • ${item.tipo === 'receita' ? 'Receita' : 'Despesa'}
                                    ${item.isDuplicate ? `<span class="md-badge-dup">${_esc(item.dupReason)}</span>` : ''}
                                    <span id="md-suspect-${idx}" class="md-badge-suspect ${item.suspectedDup && !item.isDuplicate ? '' : 'hidden'}">${_esc(item.suspectedDup || '')}</span>
                                </div>
                            </div>
                        </label>
                        <strong class="${item.tipo}">${amountFmt}</strong>
                    </div>
                    ${!item.isDuplicate ? `
                    <div class="md-item-mapping">
                        <div>
                            <label style="font-size:0.72rem;">Categoria${catHint}</label>
                            <select id="md-cat-${idx}" onchange="MarkdownImportModule.updateItemCategory(${idx}, this.value)">
                                ${catOptions}
                            </select>
                        </div>
                        <div>
                            <label style="font-size:0.72rem;">Conta/Cartão${accHint}</label>
                            <select id="md-pay-${idx}" onchange="MarkdownImportModule.updateItemPayment(${idx}, this.value)">
                                ${payOptions}
                            </select>
                        </div>
                        <div>
                            <div class="md-date-label-row">
                                <label style="font-size:0.72rem;" id="md-date-lbl-${idx}">Data no Orçamento</label>
                                <button type="button" id="md-recalc-${idx}" class="md-btn-recalc hidden" onclick="MarkdownImportModule.resetManualDate(${idx})">Recalcular</button>
                            </div>
                            <input type="date"
                                   id="md-date-${idx}"
                                   value="${item.finalDate}"
                                   onchange="MarkdownImportModule.updateItemDate(${idx}, this.value)">
                        </div>
                    </div>` : ''}
                </div>
            `;
        }).join('');

        validItems.forEach((item, idx) => {
            if (item.isDuplicate) return;
            const catSel = document.getElementById(`md-cat-${idx}`);
            const paySel = document.getElementById(`md-pay-${idx}`);
            if (catSel) catSel.value = item.mappedCategory;
            if (paySel) paySel.value = item.accountMatched ? item.mappedPayment : UNSELECTED_ACCOUNT;
        });
    }

    function _syncCardVisualState(idx) {
        const item = _parsedState?.validItems[idx];
        const card = document.getElementById(`md-card-${idx}`);
        if (!item || !card) return;

        card.classList.toggle('needs-account', !item.accountMatched && !item.isDuplicate);
        card.classList.toggle('needs-review', item.accountMatched && !item.categoryMatched && !item.isDuplicate);

        const dateInput = document.getElementById(`md-date-${idx}`);
        const dateLbl = document.getElementById(`md-date-lbl-${idx}`);
        const btnRecalc = document.getElementById(`md-recalc-${idx}`);
        if (dateInput && dateInput.value !== item.finalDate) dateInput.value = item.finalDate;
        if (dateLbl) dateLbl.textContent = item.manualDateOverride ? 'Data (manual)' : 'Data no Orçamento';
        if (btnRecalc) btnRecalc.classList.toggle('hidden', !item.manualDateOverride);

        const suspectEl = document.getElementById(`md-suspect-${idx}`);
        if (suspectEl) {
            item.suspectedDup = _findSuspectedDuplicate(item);
            suspectEl.textContent = item.suspectedDup || '';
            suspectEl.classList.toggle('hidden', !item.suspectedDup || item.isDuplicate);
        }
    }

    function recalculateDates() {
        if (!_parsedState) return;
        const { applyInvoiceRule, cycleStartDay } = _getRuleControls();
        _parsedState.validItems.forEach((item, idx) => {
            if (!item.isDuplicate && !item.manualDateOverride) {
                item.finalDate = window.calculateInvoiceDate(item.rawDate, item.mappedPayment, item.tipo, { applyInvoiceRule, cycleStartDay });
                _syncCardVisualState(idx);
            }
        });
        _renderPreviewSummary();
    }

    function toggleItem(idx, checked) {
        if (_parsedState && _parsedState.validItems[idx]) {
            _parsedState.validItems[idx].selected = checked;
            _renderPreviewSummary();
        }
    }

    function updateItemCategory(idx, cat) {
        if (_parsedState && _parsedState.validItems[idx]) {
            const item = _parsedState.validItems[idx];
            item.mappedCategory = cat;
            item.categoryMatched = (cat !== 'A revisar' && cat !== 'Sem Categoria');
            _syncCardVisualState(idx);
            _renderPreviewSummary();
        }
    }

    function updateItemPayment(idx, payment) {
        if (!_parsedState || !_parsedState.validItems[idx]) return;
        const item = _parsedState.validItems[idx];
        const wasUnmatched = !item.accountMatched;

        if (payment === UNSELECTED_ACCOUNT) {
            item.mappedPayment = '';
            item.accountMatched = false;
        } else {
            item.mappedPayment = payment;
            item.accountMatched = true;
        }

        if (wasUnmatched && item.accountMatched) {
            item.selected = true;
            const chk = document.getElementById(`md-chk-${idx}`);
            if (chk) chk.checked = true;
        }

        // Preserva data manual se o usuário já tiver editado; caso contrário, recalcula automaticamente
        if (!item.manualDateOverride) {
            const { applyInvoiceRule, cycleStartDay } = _getRuleControls();
            item.finalDate = window.calculateInvoiceDate(item.rawDate, item.mappedPayment, item.tipo, { applyInvoiceRule, cycleStartDay });
        }

        _syncCardVisualState(idx);
        _renderPreviewSummary();
    }

    function updateItemDate(idx, newDate) {
        if (_parsedState && _parsedState.validItems[idx] && _isValidIsoDate(newDate)) {
            const item = _parsedState.validItems[idx];
            item.finalDate = newDate;
            item.manualDateOverride = true;
            _syncCardVisualState(idx);
            _renderPreviewSummary();
        }
    }

    function resetManualDate(idx) {
        if (!_parsedState || !_parsedState.validItems[idx]) return;
        const item = _parsedState.validItems[idx];
        item.manualDateOverride = false;
        const { applyInvoiceRule, cycleStartDay } = _getRuleControls();
        item.finalDate = window.calculateInvoiceDate(item.rawDate, item.mappedPayment, item.tipo, { applyInvoiceRule, cycleStartDay });
        _syncCardVisualState(idx);
        _renderPreviewSummary();
    }

    function _splitCentavos(totalCentavos, n) {
        const base = Math.floor(totalCentavos / n);
        const remainder = totalCentavos % n;
        return Array.from({ length: n }, (_, i) => (base + (i < remainder ? 1 : 0)) / 100);
    }

    function _addMonthsIso(isoDate, monthsToAdd) {
        const [y, m, d] = isoDate.split('-').map(Number);
        const totalMonths = (y * 12 + (m - 1)) + monthsToAdd;
        const iy = Math.floor(totalMonths / 12);
        const im = (totalMonths % 12) + 1;
        const maxDay = new Date(iy, im, 0).getDate();
        const safeDay = Math.min(d, maxDay);
        return `${iy}-${String(im).padStart(2, '0')}-${String(safeDay).padStart(2, '0')}`;
    }

    async function confirmImport() {
        if (!_parsedState) return;
        const { validItems, invalidItems } = _parsedState;
        const commitErr = document.getElementById('md-import-commit-error');
        if (commitErr) { commitErr.classList.add('hidden'); commitErr.textContent = ''; }

        if (typeof auth !== 'undefined' && !auth.currentUser) {
            if (commitErr) {
                commitErr.textContent = 'Faça login na sua conta antes de gravar no Firebase.';
                commitErr.classList.remove('hidden');
            }
            return;
        }

        const btn = document.getElementById('btn-confirm-md-import');
        if (btn) { btn.disabled = true; btn.textContent = 'Validando e gravando...'; }

        try {
            let duplicatedCount = validItems.filter(i => i.isDuplicate).length;
            const errorCount = invalidItems.length;
            let toImport = validItems.filter(i => i.selected && !i.isDuplicate && i.accountMatched);

            // Revalidação final na nuvem contra condição de corrida antes de gravar
            if (typeof FirebaseModule !== 'undefined' && typeof FirebaseModule.checkDocsExist === 'function') {
                const cloudNow = await FirebaseModule.checkDocsExist('transactions', toImport.map(i => i.primaryDocId));
                const filtered = [];
                toImport.forEach(item => {
                    if (cloudNow.has(item.primaryDocId)) {
                        duplicatedCount++;
                    } else {
                        filtered.push(item);
                    }
                });
                toImport = filtered;
            }

            const docsToCreate = [];
            toImport.forEach((item) => {
                if (item.parcelas && item.parcelas > 1) {
                    const amounts = _splitCentavos(item.valorCentavos, item.parcelas);
                    for (let p = 0; p < item.parcelas; p++) {
                        docsToCreate.push({
                            id: `${item.baseId}_${p}`,
                            type: item.tipo,
                            amount: amounts[p],
                            category: item.mappedCategory,
                            date: _addMonthsIso(item.finalDate, p),
                            desc: `${item.descricao} (${p + 1}/${item.parcelas})`,
                            isRecurring: false,
                            paymentMethod: item.mappedPayment,
                            importUid: item.uid,
                            importPurchaseDate: item.rawDate,
                            importOrigem: item.origem,
                            importObs: item.observacao
                        });
                    }
                } else {
                    docsToCreate.push({
                        id: item.baseId,
                        type: item.tipo,
                        amount: item.valorCentavos / 100,
                        category: item.mappedCategory,
                        date: item.finalDate,
                        desc: item.descricao,
                        isRecurring: false,
                        paymentMethod: item.mappedPayment,
                        importUid: item.uid,
                        importPurchaseDate: item.rawDate,
                        importOrigem: item.origem,
                        importObs: item.observacao
                    });
                }
            });

            // Cloud-First: grava no Firebase em lote ANTES de mutar estado local
            let syncStatus = 'synced';
            if (docsToCreate.length > 0 && typeof FirebaseModule !== 'undefined') {
                const batchRes = await FirebaseModule.syncBatch('transactions', docsToCreate);
                syncStatus = batchRes.status;
            }

            // Só muta estado local e localStorage se a escrita foi aceita ou enfileirada offline sem erro
            if (docsToCreate.length > 0) {
                docsToCreate.forEach(tx => transactions.push(tx));
                saveData();
                updateAllViews();
            }

            const offlineBanner = syncStatus === 'pending_offline'
                ? `<div class="md-alert-offline"><strong>Modo offline / rede lenta:</strong> os lançamentos foram salvos no dispositivo e estão na fila do Firebase para sincronizar assim que a conexão estabilizar.</div>`
                : '';

            const resultEl = document.getElementById('md-import-step-result');
            if (resultEl) {
                resultEl.innerHTML = `
                    <h4 style="text-align:center; margin-bottom:0.75rem;">
                        ${syncStatus === 'pending_offline' ? 'Importação Salva (Sincronização Pendente)' : 'Importação Concluída no Firebase'}
                    </h4>
                    ${offlineBanner}
                    <div class="md-result-grid">
                        <div class="md-stat-box"><small>Importados</small><strong style="color:var(--success);">${toImport.length}</strong></div>
                        <div class="md-stat-box"><small>Ignorados (Duplicados)</small><strong style="color:var(--warning);">${duplicatedCount}</strong></div>
                        <div class="md-stat-box"><small>Com Erro</small><strong style="color:var(--danger);">${errorCount}</strong></div>
                    </div>
                    <button type="button" class="btn-dark-gold btn-block" style="padding:0.75rem; border-radius:8px;" onclick="MarkdownImportModule.close()">Fechar</button>
                `;
            }

            _parsedState = null;
            document.getElementById('md-import-step-preview')?.classList.add('hidden');
            resultEl?.classList.remove('hidden');
        } catch (err) {
            console.error('[MarkdownImport] Falha na gravação:', err);
            if (commitErr) {
                commitErr.textContent = `Falha ao gravar no Firebase: ${err.message || 'verifique sua conexão e permissões'}. Nenhum dado local foi alterado.`;
                commitErr.classList.remove('hidden');
            }
        } finally {
            if (btn) { btn.disabled = false; btn.textContent = 'Confirmar e Gravar no Firebase'; }
        }
    }

    return {
        open,
        close,
        requestClose,
        backToInput,
        parseAndPreview,
        recalculateDates,
        toggleItem,
        updateItemCategory,
        updateItemPayment,
        updateItemDate,
        resetManualDate,
        confirmImport
    };
})();
