// === ARQUIVO: firebase-service.js ===
const firebaseConfig = {
  apiKey: "AIzaSyB-Mf1-G1dgIjmgFHDqDr1irGqTmFK8BxI",
  authDomain: "minhas-economias-46029.firebaseapp.com",
  projectId: "minhas-economias-46029",
  storageBucket: "minhas-economias-46029.firebasestorage.app",
  messagingSenderId: "427744923145",
  appId: "1:427744923145:web:adc2223e03d52abecd32d8",
  measurementId: "G-LQKFN76JCN"
};

firebase.initializeApp(firebaseConfig);
const auth = firebase.auth();
const db = firebase.firestore();

// ATIVAÇÃO DA PERSISTÊNCIA OFFLINE NATIVA
db.enablePersistence({ synchronizeTabs: true })
  .catch(function(err) {
      if (err.code == 'failed-precondition') {
          console.warn('[Firebase] Múltiplas abas abertas, persistência ativada apenas na primeira.');
      } else if (err.code == 'unimplemented') {
          console.warn('[Firebase] O navegador atual não suporta persistência offline.');
      }
  });

const FirebaseModule = (function() {
    function init() {
        const toggleBtn = document.getElementById('btn-login-toggle');
        const panel = document.getElementById('login-panel');
        const form = document.getElementById('login-form');
        const feedbackMsg = document.getElementById('auth-feedback');

        // --- MONITORAMENTO DE ESTADO ---
        auth.onAuthStateChanged((user) => {
            const formEl = document.getElementById('login-form');
            const loggedInView = document.getElementById('logged-in-view');
            const emailDisplay = document.getElementById('user-email-display');

            if (user) {
                console.log('🟢 [Firebase] Status: Conectado como', user.email);
                fetchUserData(); 
                if (toggleBtn) {
                    toggleBtn.style.color = 'var(--primary)';
                    toggleBtn.title = "Minha Conta";
                }
                if (formEl) formEl.classList.add('hidden');
                if (loggedInView) loggedInView.classList.remove('hidden');
                if (emailDisplay) emailDisplay.textContent = user.email;
            } else {
                console.log('⚪ [Firebase] Status: Desconectado.');
                if (toggleBtn) {
                    toggleBtn.style.color = 'currentColor';
                    toggleBtn.title = "Acessar Conta";
                }
                if (formEl) formEl.classList.remove('hidden');
                if (loggedInView) loggedInView.classList.add('hidden');
            }
        });

        if (toggleBtn) {
            toggleBtn.addEventListener('click', () => panel.classList.toggle('hidden'));
        }

        if (form) {
            form.addEventListener('submit', (e) => {
                e.preventDefault();
                const email = document.getElementById('auth-email').value;
                const pass = document.getElementById('auth-password').value;
                
                console.log('⏳ [Firebase] Tentando logar com o email:', email);
                
                if (feedbackMsg) {
                    feedbackMsg.style.display = 'block';
                    feedbackMsg.style.color = 'var(--text-light)';
                    feedbackMsg.textContent = 'Autenticando...';
                }

                auth.signInWithEmailAndPassword(email, pass)
                    .then((userCredential) => {
                        console.log('✅ [Firebase] Sucesso! ID do usuário:', userCredential.user.uid);
                        
                        if (feedbackMsg) {
                            feedbackMsg.style.color = 'var(--primary)';
                            feedbackMsg.textContent = 'Conectado com sucesso!';
                        }

                        setTimeout(() => {
                            panel.classList.add('hidden');
                            if (feedbackMsg) feedbackMsg.style.display = 'none';
                        }, 1500);

                        form.reset();
                        if (typeof updateAllViews === 'function') updateAllViews();
                    })
                    .catch(err => {
                        console.error('❌ [Firebase] Erro de Autenticação. Código:', err.code, ' | Detalhe:', err.message);
                        
                        if (feedbackMsg) {
                            feedbackMsg.style.color = 'var(--danger)';
                            if (err.code === 'auth/invalid-credential' || err.code === 'auth/wrong-password' || err.code === 'auth/user-not-found') {
                                feedbackMsg.textContent = 'E-mail ou senha incorretos.';
                            } else {
                                feedbackMsg.textContent = 'Erro na conexão. Veja o console.';
                            }
                        }
                    });
            });
        }
        
        // --- LOGOUT ---
        const btnLogout = document.getElementById('btn-logout');
        if (btnLogout) {
            btnLogout.addEventListener('click', () => {
                auth.signOut().then(() => {
                    if (panel) panel.classList.add('hidden');
                });
            });
        }
    }

    const BATCH_CHUNK_LIMIT = 450; // Margem de segurança abaixo do limite de 500 do Firestore
    const SERVER_ACK_TIMEOUT_MS = 8000;

    async function syncData(collectionName, dataObj) {
        if (!auth.currentUser) {
            console.warn(`Usuário não autenticado. ${collectionName} salvo apenas localmente.`);
            return;
        }
        try {
            await db.collection('users').doc(auth.currentUser.uid).collection(collectionName).doc(dataObj.id).set(dataObj);
            console.log(`${collectionName} sincronizado com a nuvem.`);
        } catch (error) {
            console.error(`Erro ao sincronizar ${collectionName}:`, error);
        }
    }

    /**
     * Verifica existência apenas dos IDs candidatos (custo O(M) em vez de O(N)).
     * Retorna Set com os IDs já presentes no Firestore (ou no cache local se offline).
     */
    async function checkDocsExist(collectionName, docIds) {
        const existingIds = new Set();
        if (!auth.currentUser || !Array.isArray(docIds) || docIds.length === 0) {
            return existingIds;
        }

        const colRef = db.collection('users').doc(auth.currentUser.uid).collection(collectionName);
        const uniqueIds = [...new Set(docIds.filter(id => typeof id === 'string' && id.trim() && !id.includes('/')))];

        const checks = uniqueIds.map(async (id) => {
            let timerId;
            try {
                const getPromise = navigator.onLine
                    ? colRef.doc(id).get({ source: 'server' })
                    : colRef.doc(id).get({ source: 'cache' });

                const timeoutPromise = new Promise((_, reject) => {
                    timerId = setTimeout(() => reject(new Error('timeout')), 4000);
                });

                const snap = await Promise.race([getPromise, timeoutPromise]);
                if (snap && snap.exists) existingIds.add(id);
            } catch {
                // Fallback silencioso para cache local caso rede oscile
                try {
                    const cachedSnap = await colRef.doc(id).get({ source: 'cache' });
                    if (cachedSnap && cachedSnap.exists) existingIds.add(id);
                } catch {
                    // Não encontrado no cache local
                }
            } finally {
                clearTimeout(timerId);
            }
        });

        await Promise.all(checks);
        return existingIds;
    }

    /**
     * Grava um lote de documentos usando WriteBatch particionado.
     * - Repassa erros reais (ex.: permission-denied, unauthenticated).
     * - Com enablePersistence ativo, não trava indefinidamente se offline.
     * @returns {Promise<{ status: 'synced' | 'pending_offline', count: number }>}
     */
    async function syncBatch(collectionName, items) {
        if (!auth.currentUser) {
            throw new Error('Usuário não autenticado. Faça login antes de gravar no Firebase.');
        }
        if (!Array.isArray(items) || items.length === 0) {
            return { status: 'synced', count: 0 };
        }

        const colRef = db.collection('users').doc(auth.currentUser.uid).collection(collectionName);
        const commitPromises = [];

        for (let i = 0; i < items.length; i += BATCH_CHUNK_LIMIT) {
            const chunk = items.slice(i, i + BATCH_CHUNK_LIMIT);
            const batch = db.batch();
            chunk.forEach((dataObj) => {
                batch.set(colRef.doc(dataObj.id), dataObj);
            });
            commitPromises.push(batch.commit());
        }

        const allCommits = Promise.all(commitPromises);

        // Se explicitamente offline, o SDK já persistiu no IndexedDB local; não travar aguardando servidor
        if (!navigator.onLine) {
            allCommits.catch(err => console.error('[Firebase] Erro ao sincronizar lote offline:', err));
            return { status: 'pending_offline', count: items.length };
        }

        // Online: aguarda confirmação do servidor com timeout de segurança para redes instáveis
        let timerId;
        const timeoutSymbol = Symbol('timeout');
        const timeoutPromise = new Promise((resolve) => {
            timerId = setTimeout(() => resolve(timeoutSymbol), SERVER_ACK_TIMEOUT_MS);
        });

        try {
            const result = await Promise.race([
                allCommits.then(() => 'synced'),
                timeoutPromise
            ]);

            if (result === timeoutSymbol) {
                allCommits.catch(err => console.error('[Firebase] Erro pós-timeout ao sincronizar lote:', err));
                return { status: 'pending_offline', count: items.length };
            }

            return { status: 'synced', count: items.length };
        } finally {
            clearTimeout(timerId);
        }
    }

    async function deleteData(collectionName, id) {
        if (!auth.currentUser) return;
        try {
            await db.collection('users').doc(auth.currentUser.uid).collection(collectionName).doc(id).delete();
            console.log(`${id} removido da nuvem.`);
        } catch (error) {
            console.error(`Erro ao deletar em ${collectionName}:`, error);
        }
    }

    async function fetchUserData() {
        if (!auth.currentUser) return;
        const uid = auth.currentUser.uid;
        try {
            // A) Sincronizar Transações
            const transRef = await db.collection('users').doc(uid).collection('transactions').get();
            if(!transRef.empty) {
                transactions = transRef.docs.map(doc => doc.data());
                localStorage.setItem('fin_transactions', JSON.stringify(transactions));
            }

            // B) Sincronizar Categorias (via CategoryManager para notificar todos os módulos)
            const catRef = await db.collection('users').doc(uid).collection('categories').get();
            if(!catRef.empty) {
                const cloudCategories = [];
                const catDocs = []; // Armazena os objetos completos com parentId

                catRef.docs.forEach(doc => {
                    const data = doc.data();
                    cloudCategories.push(data.name);
                    catDocs.push(data);
                });

                // 1. Salva a lista plana padrão
                localStorage.setItem('fin_categories', JSON.stringify(cloudCategories));

                // 2. Reconstrói os vínculos de grupo (fin_category_groups) com base na nuvem
                if (typeof CategoryGroups !== 'undefined') {
                    // Carrega a estrutura base limpa
                    const baseGroups = CategoryGroups.getFixedParents().map(p => ({ ...p, isFixed: true, subcategories: [] }));

                    catDocs.forEach(catData => {
                        if (catData.parentId) {
                            const targetGroup = baseGroups.find(g => g.id === catData.parentId);
                            if (targetGroup && !targetGroup.subcategories.includes(catData.name)) {
                                targetGroup.subcategories.push(catData.name);
                            }
                        }
                    });
                    
                    // Persiste a árvore reconstruída no localStorage
                    localStorage.setItem('fin_category_groups', JSON.stringify(baseGroups));
                }

                // CategoryManager reinicia com os dados da nuvem processados
                if (typeof CategoryManager !== 'undefined') {
                    CategoryManager.init();
                }
            }

            // C) Sincronizar Orçamentos
            const budgetRef = await db.collection('users').doc(uid).collection('budgets').get();
            if(!budgetRef.empty) {
                const budgetData = budgetRef.docs.map(doc => doc.data());
                localStorage.setItem('fin_budgets', JSON.stringify(budgetData));
                if (typeof BudgetModule !== 'undefined') BudgetModule.loadFromStorage();
            }

            // D) Sincronizar Preferências (Pinned Budgets)
            const prefRef = await db.collection('users').doc(uid).collection('preferences').doc('pinned').get();
            if (prefRef.exists) {
                const data = prefRef.data();
                localStorage.setItem('fin_pinned_budgets', JSON.stringify(data.categories));
                if (typeof pinnedBudgets !== 'undefined') {
                    pinnedBudgets = data.categories;
                }
            }

            // --- NOVO: Sincronizar Sync Dates (Cards de Sincronização) ---
            const syncRef = await db.collection('users').doc(uid).collection('preferences').doc('sync_dates').get();
            if (syncRef.exists) {
                const data = syncRef.data();
                if (typeof SyncModule !== 'undefined') SyncModule.loadFromCloud(data.dates);
            }

            // --- Sincronizar Configurações do Projetor de Gastos (Pacing) ---
            const projectorRef = await db.collection('users').doc(uid).collection('preferences').doc('projector').get();
            if (projectorRef.exists) {
                const prefData = projectorRef.data();
                if (prefData && prefData.data) {
                    localStorage.setItem('fin_projector_config', JSON.stringify(prefData.data));
                }
            }

            // F) Sincronizar Status de Conferência do Extrato
            const confRef = await db.collection('users').doc(uid).collection('preferences').doc('confirmed_items').get();
            if (confRef.exists) {
                const data = confRef.data();
                if (typeof ExtractModule !== 'undefined' && ExtractModule.loadConfirmedFromCloud) {
                    ExtractModule.loadConfirmedFromCloud(data.items || {});
                } else {
                    // Fallback de segurança caso o módulo ainda não esteja pronto na ordem de carregamento
                    localStorage.setItem('fin_confirmed_items', JSON.stringify(data.items || {}));
                }
            }

            // E) Invalidar cache e atualizar a Interface
            if (typeof window.invalidateExpenseCache === 'function') {
                window.invalidateExpenseCache();
            }
            if (typeof updateCategorySelect === 'function') updateCategorySelect();
            if (typeof BudgetModule !== 'undefined') BudgetModule.updateCategoryOptions();
            if (typeof updateAllViews === 'function') updateAllViews();

            console.log('🔄 [Firebase] Sincronização de entrada (Download) concluída!');
        } catch (error) {
            console.error('❌ Erro ao buscar dados da nuvem:', error);
        }
    }

    return { init, syncData, syncBatch, checkDocsExist, deleteData, fetchUserData };
})();

document.addEventListener('DOMContentLoaded', () => FirebaseModule.init());
