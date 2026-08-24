const dbName = "RipLogDB";
const dbVersion = 7;
const storeName = "jobs";
let db;
let allJobsCache = [];
function inicializarBanco() {
    const request = indexedDB.open(dbName, dbVersion);

    request.onerror = (event) => {
        console.error("Erro ao abrir banco de dados:", event.target.error);
    };

    request.onsuccess = (event) => {
        db = event.target.result;
        carregarTrabalhosBanco();
    };

    request.onupgradeneeded = (event) => {
        db = event.target.result;
        if (db.objectStoreNames.contains(storeName)) {
            db.deleteObjectStore(storeName);
        }
        const objectStore = db.createObjectStore(storeName, { keyPath: "id", autoIncrement: true });
        objectStore.createIndex("dataHoraInicio", "dataHoraInicio", { unique: false });
        objectStore.createIndex("tipoProcesso", "tipoProcesso", { unique: false });
        objectStore.createIndex("maquina", "maquina", { unique: false });
    };
}
function salvarTrabalhosBanco(jobs) {
    if (!jobs || jobs.length === 0) {
        alert("Nenhum registro de impressão válido foi encontrado neste arquivo.");
        return;
    }

    const transaction = db.transaction([storeName], "readwrite");
    const objectStore = transaction.objectStore(storeName);

    jobs.forEach(job => {
        objectStore.add(job);
    });

    transaction.oncomplete = () => {
        carregarTrabalhosBanco();
    };
}
function carregarTrabalhosBanco() {
    const transaction = db.transaction([storeName], "readonly");
    const objectStore = transaction.objectStore(storeName);
    const request = objectStore.getAll();

    request.onsuccess = (event) => {
        allJobsCache = event.target.result;
        aplicarFiltros();
    };
}
function limparBancoDados() {
    if (confirm("Tem certeza de que deseja apagar todo o histórico acumulado?")) {
        const transaction = db.transaction([storeName], "readwrite");
        const objectStore = transaction.objectStore(storeName);
        objectStore.clear();
        transaction.oncomplete = () => {
            carregarTrabalhosBanco();
        };
    }
}
document.getElementById('entradaArquivoLog').addEventListener('change', tratarEnvioArquivo);
document.getElementById('limparBanco').addEventListener('click', limparBancoDados);
document.getElementById('dataInicial').addEventListener('change', aplicarFiltros);
document.getElementById('dataFinal').addEventListener('change', aplicarFiltros);
document.getElementById('filtroProcesso').addEventListener('change', aplicarFiltros);
document.getElementById('filtroMaquina').addEventListener('change', aplicarFiltros);
document.getElementById('limparFiltros').addEventListener('click', redefinirFiltros);
document.getElementById('imprimirRelatorio').addEventListener('click', imprimirRelatorioFiltrado);
let currentFilteredJobs = [];
function tratarEnvioArquivo(event) {
    const file = event.target.files[0];
    if (!file) return;

    const selectedMachine = document.getElementById('maquinaImportacao').value;
    const display = document.getElementById('nomeArquivoExibicao');
    
    display.innerHTML = `<strong style="color: #007bff;">Carregando arquivo... Aguarde.</strong>`;

    const reader = new FileReader();
    
    reader.onload = function(e) {
        setTimeout(() => {
            const htmlString = decodificarBufferLog(e.target.result);
            const parser = new DOMParser();
            const doc = parser.parseFromString(htmlString, 'text/html');
            
            const allTables = Array.from(doc.querySelectorAll('table'));
            
            const validTables = allTables.filter(table => {
                const text = table.textContent.toLowerCase();
                return text.includes("arquivo") && (text.includes("dimens") || text.includes("tamanho"));
            });

            if (validTables.length === 0) {
                display.innerHTML = `<strong style="color: red;">Nenhum log encontrado.</strong>`;
                alert("Não foi possível encontrar as tabelas de impressão neste arquivo.");
                return;
            }

            processarTabelasEmLotes(validTables, selectedMachine, display, file.name, function(parsedJobs) {
                salvarTrabalhosBanco(parsedJobs);
                event.target.value = '';
            });
        }, 100);
    };
    
    reader.readAsArrayBuffer(file);
}

function decodificarBufferLog(buffer) {
    const bytes = new Uint8Array(buffer);
    const probe = new TextDecoder('ascii').decode(bytes.slice(0, 8192)).toLowerCase();
    let encoding = 'utf-8';
    if (/charset\s*=\s*(?:windows-1252|iso-8859-1|latin1)/i.test(probe)) encoding = 'windows-1252';
    try { return new TextDecoder(encoding).decode(bytes); }
    catch (_) { return new TextDecoder('utf-8').decode(bytes); }
}
function processarTabelasEmLotes(tablesArray, machine, displayElement, fileName, onComplete) {
    const jobs = [];
    let currentIndex = 0;
    const batchSize = 250; 
    const historicoRip = new Map(); // Adicionado para guardar histórico de dimensões do RIP

    function processarProximoLote() {
        const end = Math.min(currentIndex + batchSize, tablesArray.length);

        for (let i = currentIndex; i < end; i++) {
            const table = tablesArray[i];
            const job = processarTabelaDOM(table, machine, historicoRip);
            if (job) jobs.push(job);
        }

        currentIndex = end;

        if (currentIndex < tablesArray.length) {
            const percent = ((currentIndex / tablesArray.length) * 100).toFixed(1);
            displayElement.innerHTML = `<strong style="color: #007bff;">Extraindo dados... (${percent}%)</strong>`;
            setTimeout(processarProximoLote, 0);
        } else {
            displayElement.innerHTML = `<strong style="color: #28a745;">Importação concluída: ${fileName}</strong>`;
            onComplete(jobs);
        }
    }

    processarProximoLote();
}
function processarTabelaDOM(table, machine, historicoRip) {
    const rawText = limparTexto(table.textContent);
    const normalizedText = normalizarTexto(rawText).toLowerCase();
    const header = normalizarTexto(table.querySelector('h1')?.textContent || '').toLowerCase();

    const tipoProcesso = header.includes('iniciar a impressao') ||
        normalizedText.includes('iniciar a impressao') ||
        normalizedText.includes('tipo de trabalho trabalho de impressao')
        ? 'Impressão' : 'RIP';
    const isPrint = tipoProcesso === 'Impressão';

    const job = {
        maquina: machine, tipoProcesso, arquivo: '', dimensaoOriginal: '', copias: 1,
        dataHoraInicio: '', dataHoraFim: '', informacoes: rawText, isAbortado: false,
        dataObjeto: null, metrosCorridos: 0
    };

    table.querySelectorAll('tr').forEach(row => {
        const cells = row.querySelectorAll('th, td');
        if (cells.length < 2) return;
        const key = normalizarTexto(cells[0].textContent).toLowerCase();
        const value = limparTexto(cells[1].textContent);
        if (key === 'arquivo' || key === 'documento') job.arquivo = value.split('\\').pop().split('/').pop().trim();
        else if (key.includes('dimens') || key.includes('tamanho')) job.dimensaoOriginal = value;
        else if (key.includes('copia') || key.includes('quantidade')) job.copias = parseInt(value, 10) || 1;
        else if (key.includes('inicio') && (key.includes('rip') || key.includes('saida'))) job.dataHoraInicio = value;
        else if ((key.includes('termino') || key.includes('finalizacao') || key.includes('fim')) && (key.includes('rip') || key.includes('saida'))) job.dataHoraFim = value;
    });

    if (!job.arquivo) {
        const m = rawText.match(/(?:Arquivo|Documento)[:\s]+(.+?)(?=Tamanho do Arquivo|Dimens[aã]o|Tipo de Trabalho|Quantidade|In[íi]cio|Data e Hora|$)/i);
        if (m) job.arquivo = m[1].trim().split('\\').pop().split('/').pop();
    }
    if (!job.dimensaoOriginal) {
        const m = rawText.match(/(?:Dimens[aã]o|Tamanho)[:\s]+([\d.,]+\s*x\s*[\d.,]+\s*(?:cm|in|mm))/i);
        if (m) job.dimensaoOriginal = m[1].trim();
    }

    if (normalizedText.includes('impressao abortada') || normalizedText.includes('aborted') || normalizedText.includes('abortad')) {
        job.isAbortado = true;
    } else if (isPrint && !job.dataHoraFim) {
        job.isAbortado = true;
    }

    if (job.arquivo) {
        job.dataObjeto = interpretarDataLog(job.dataHoraInicio);
        
        if (historicoRip) {
            if (job.tipoProcesso === 'RIP') {
                if (!historicoRip.has(job.arquivo)) {
                    historicoRip.set(job.arquivo, []);
                }
                const dataFimRip = interpretarDataLog(job.dataHoraFim) || job.dataObjeto;
                if (dataFimRip) {
                    historicoRip.get(job.arquivo).push({
                        dimensaoOriginal: job.dimensaoOriginal,
                        dataHoraFim: dataFimRip
                    });
                }
            } else if (job.tipoProcesso === 'Impressão') {
                if (historicoRip.has(job.arquivo) && job.dataObjeto) {
                    const todosRips = historicoRip.get(job.arquivo);
                    const ripsValidos = todosRips.filter(rip => rip.dataHoraFim <= job.dataObjeto);
                    
                    if (ripsValidos.length > 0) {
                        const ripCorreto = ripsValidos[ripsValidos.length - 1];
                        job.dimensaoOriginal = ripCorreto.dimensaoOriginal;
                    }
                }
            }
        }

        job.metrosCorridos = calcularMetrosCorridos(job.dimensaoOriginal, job.copias);
        return job;
    }
    return null;
}
function redefinirFiltros() {
    document.getElementById('dataInicial').value = '';
    document.getElementById('dataFinal').value = '';
    document.getElementById('filtroProcesso').value = 'todos';
    document.getElementById('filtroMaquina').value = 'todas';
    aplicarFiltros();
}

function limparTexto(str) {
    if (!str) return '';
    return str.replace(/&nbsp;/g, ' ').replace(/\u00A0/g, ' ').replace(/\s+/g, ' ').trim();
}

function normalizarTexto(str) {
    return limparTexto(str).normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

function calcularMetrosCorridos(dimStr, copies) {
    let length = 0;
    const regex = /([\d.,]+)\s*x\s*([\d.,]+)\s*(cm|in|mm)/i;
    if (!dimStr) return 0;
    
    const match = dimStr.match(regex);

    if (match) {
        length = parseFloat(match[2].replace(',', '.'));
        const unit = match[3].toLowerCase();

        if (unit === 'in') length = length * 2.54;
        if (unit === 'mm') length = length / 10;

        return (length / 100) * copies;
    }

    return 0;
}

function interpretarDataLog(dateStr) {
    if (!dateStr) return null;
    
    const brMatch = dateStr.match(/(\d{2})\/(\d{2})\/(\d{4})(?:\s+(\d{2}):(\d{2})(?::(\d{2}))?)?/);
    if (brMatch) {
        const [, day, month, year, hours = 0, minutes = 0, seconds = 0] = brMatch;
        return new Date(year, month - 1, day, hours, minutes, seconds);
    }

    const parsed = new Date(dateStr);
    return isNaN(parsed.getTime()) ? null : parsed;
}

function aplicarFiltros() {
    const startDateVal = document.getElementById('dataInicial').value;
    const endDateVal = document.getElementById('dataFinal').value;
    const processVal = document.getElementById('filtroProcesso').value;
    const machineVal = document.getElementById('filtroMaquina').value;

    let dataInicial = startDateVal ? new Date(startDateVal + "T00:00:00") : null;
    let dataFinal = endDateVal ? new Date(endDateVal + "T23:59:59") : null;

    const filteredJobs = allJobsCache.filter(job => {
        const jobDate = interpretarDataLog(job.dataHoraInicio);

        if (dataInicial && jobDate && jobDate < dataInicial) return false;
        if (dataFinal && jobDate && jobDate > dataFinal) return false;
        if (processVal !== 'todos' && job.tipoProcesso !== processVal) return false;
        if (machineVal !== 'todas' && job.maquina !== machineVal) return false;

        return true;
    });

    const registrosOrdenados = filteredJobs.slice().sort((primeiro, segundo) => {
        const dataPrimeiro = interpretarDataLog(primeiro.dataHoraInicio)?.getTime() || 0;
        const dataSegundo = interpretarDataLog(segundo.dataHoraInicio)?.getTime() || 0;
        return dataSegundo - dataPrimeiro;
    });
    currentFilteredJobs = registrosOrdenados;
    atualizarInterface(registrosOrdenados);
}


function escaparHtml(value) {
    return String(value ?? '-').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
}

function imprimirRelatorioFiltrado() {
    const jobs = currentFilteredJobs;
    const inicioPeriodo = document.getElementById('dataInicial').value || 'Não informado';
    const fimPeriodo = document.getElementById('dataFinal').value || 'Não informado';
    const maquina = document.getElementById('filtroMaquina').selectedOptions[0].textContent;
    const processo = document.getElementById('filtroProcesso').selectedOptions[0].textContent;
    const totalMetros = jobs.filter((trabalho) => trabalho.tipoProcesso === 'Impressão' && !trabalho.isAbortado).reduce((soma, trabalho) => soma + (trabalho.metrosCorridos || 0), 0);
    const linhas = jobs.slice().map((trabalho) => `<tr><td>${escaparHtml(trabalho.maquina)}</td><td class="arquivo">${escaparHtml(trabalho.arquivo)}</td><td class="inicio">${escaparHtml(trabalho.dataHoraInicio)}</td><td>${escaparHtml(trabalho.dataHoraFim)}</td><td>${escaparHtml(trabalho.tipoProcesso)}</td><td>${trabalho.isAbortado ? 'Abortado' : 'Concluído'}</td><td>${escaparHtml(trabalho.dimensaoOriginal)}</td><td>${escaparHtml(trabalho.copias)}</td><td class="metros">${trabalho.tipoProcesso === 'Impressão' ? (trabalho.metrosCorridos || 0).toFixed(2) + ' m' : '-'}</td></tr>`).join('');
    const relatorio = `<!doctype html><html lang="pt-BR"><head><meta charset="UTF-8"><title>Relatório FlexPrint</title><style>
    @page{size:A4 landscape;margin:12mm}*{box-sizing:border-box;box-shadow:none!important;text-shadow:none!important}body{margin:0;color:#172033;font-family:Arial,sans-serif;font-size:10px}header{display:flex;justify-content:space-between;align-items:flex-end;padding-bottom:12px;border-bottom:2px solid #172033}h1{margin:0;font-size:20px;letter-spacing:-.3px}header span{color:#64748b;font-size:9px}.filtros{display:grid;grid-template-columns:repeat(4,1fr);gap:16px;padding:10px 0 12px;border-bottom:1px solid #cbd5e1;color:#64748b}.filtros strong{display:block;margin-top:3px;color:#172033;font-size:10px}.resumo{display:grid;grid-template-columns:1.5fr 1fr 1fr;gap:10px;margin:14px 0}.cartao{padding:10px 12px;border:1px solid #cbd5e1;border-radius:8px;background:#f8fafc}.cartao span{display:block;color:#64748b;font-size:9px}.cartao strong{display:block;margin-top:4px;font-size:17px;color:#172033}.tabela{width:100%;border-collapse:collapse;table-layout:fixed;font-size:9px}th{padding:8px 6px;text-align:left;color:#475569;background:#e9eff5;border-bottom:2px solid #b8c5d4}td{padding:8px 6px;color:#334155;border-bottom:1px solid #dbe2ea;vertical-align:top;overflow-wrap:anywhere}tbody tr:nth-child(even){background:#f8fafc}td.arquivo{font-weight:700;color:#172033;font-size:10px}td.inicio,td.metros{font-weight:700;color:#007c70;font-size:10px}th:nth-child(1){width:7%}th:nth-child(2){width:23%}th:nth-child(3){width:14%}th:nth-child(4){width:14%}th:nth-child(5){width:10%}th:nth-child(6){width:10%}th:nth-child(7){width:10%}th:nth-child(8){width:5%}th:nth-child(9){width:7%}</style></head><body><header><h1>Histórico de produção</h1><span>FlexPrint · Relatório gerado em ${new Date().toLocaleString('pt-BR')}</span></header><div class="filtros"><div>Período<strong>${escaparHtml(inicioPeriodo)} até ${escaparHtml(fimPeriodo)}</strong></div><div>Máquina<strong>${escaparHtml(maquina)}</strong></div><div>Processo<strong>${escaparHtml(processo)}</strong></div><div>Registros<strong>${jobs.length}</strong></div></div><div class="resumo"><div class="cartao"><span>Metragem impressa concluída</span><strong>${totalMetros.toFixed(2)} m</strong></div><div class="cartao"><span>Impressões concluídas</span><strong>${jobs.filter((trabalho) => trabalho.tipoProcesso === 'Impressão' && !trabalho.isAbortado).length}</strong></div><div class="cartao"><span>Trabalhos abortados</span><strong>${jobs.filter((trabalho) => trabalho.isAbortado).length}</strong></div></div><table class="tabela"><thead><tr><th>Máquina</th><th>Arquivo</th><th>Início</th><th>Fim</th><th>Processo</th><th>Status</th><th>Dimensões</th><th>Cóp.</th><th>Metros</th></tr></thead><tbody>${linhas || '<tr><td colspan="9">Nenhum registro encontrado para os filtros selecionados.</td></tr>'}</tbody></table><script>window.onload=()=>window.print();</script></body></html>`;
    const janela = window.open('', '_blank');
    if (!janela) { alert('Permita pop-ups para gerar o relatório.'); return; }
    janela.document.open(); janela.document.write(relatorio); janela.document.close();
}

function atualizarInterface(jobs) {
    const tbody = document.getElementById('corpoTabelaTrabalhos');
    tbody.innerHTML = '';

    let totalMetrosImpressos = 0;
    let countImpressao = 0;
    let countAbortadas = 0;
    let countRip = 0;

    const reversedJobs = [...jobs];

    reversedJobs.forEach(job => {
        const isPrint = job.tipoProcesso === "Impressão";
        
        let statusBadge = "";
        let classMetros = "";

        if (job.isAbortado) {
            statusBadge = `<span class="distintivo distintivoAbortado">Abortado</span>`;
            classMetros = "textoRiscado";
            countAbortadas++;
        } else {
            statusBadge = `<span class="distintivo distintivoSucesso">Concluído</span>`;
            if (isPrint) {
                totalMetrosImpressos += job.metrosCorridos || 0;
                countImpressao++;
            } else {
                countRip++;
            }
        }

        const tr = document.createElement('tr');
        const procClass = isPrint ? "distintivoImpressao" : "distintivoRip";

        tr.innerHTML = `
            <td><strong>${job.maquina || '-'}</strong></td>
            <td class="nomeArquivoTabela">${job.arquivo}</td>
            <td>${job.dataHoraInicio || '-'}</td>
            <td>${job.dataHoraFim || '-'}</td>
            <td><span class="distintivo ${procClass}">${job.tipoProcesso}</span></td>
            <td>${statusBadge}</td>
            <td>${job.dimensaoOriginal || '-'}</td>
            <td>${job.copias}</td>
            <td class="${classMetros}">${isPrint ? (job.metrosCorridos || 0).toFixed(2) + ' m' : '-'}</td>
        `;
        tbody.appendChild(tr);
    });

    document.getElementById('metragemTotal').textContent = `${totalMetrosImpressos.toFixed(2)} m`;
    document.getElementById('totalTrabalhos').textContent = countImpressao;
    document.getElementById('totalAbortados').textContent = countAbortadas;
    document.getElementById('totalArquivosRip').textContent = countRip;
}

window.onload = inicializarBanco;

function inicializarMenusVisuais() {
  document.querySelectorAll('select.entrada').forEach((seletor) => {
    const menu = document.createElement('div');
    menu.className = 'menuVisual';
    const botao = document.createElement('button');
    botao.type = 'button';
    botao.className = 'botaoMenu';
    const opcoes = document.createElement('div');
    opcoes.className = 'opcoesMenu';
    const pai = seletor.parentNode;
    pai.replaceChild(menu, seletor);
    const seletorOculto = seletor;
    menu.appendChild(seletorOculto);
    menu.insertBefore(botao, seletorOculto);
    menu.appendChild(opcoes);
    const atualizarMenu = () => {
      const atual = seletorOculto.options[seletorOculto.selectedIndex];
      botao.textContent = atual ? atual.textContent : '';
      opcoes.querySelectorAll('.opcaoMenu').forEach((opcao) => opcao.classList.toggle('selecionada', opcao.dataset.valor === seletorOculto.value));
    };
    Array.from(seletorOculto.options).forEach((opcaoOriginal) => {
      const opcao = document.createElement('div');
      opcao.className = 'opcaoMenu';
      opcao.dataset.valor = opcaoOriginal.value;
      opcao.textContent = opcaoOriginal.textContent;
      opcao.addEventListener('click', () => {
        seletorOculto.value = opcaoOriginal.value;
        seletorOculto.dispatchEvent(new Event('change', { bubbles: true }));
        menu.classList.remove('aberto');
        atualizarMenu();
      });
      opcoes.appendChild(opcao);
    });
    botao.addEventListener('click', (evento) => {
      evento.stopPropagation();
      document.querySelectorAll('.menuVisual.aberto').forEach((aberto) => aberto.classList.remove('aberto'));
      menu.classList.toggle('aberto');
    });
    seletorOculto.addEventListener('change', atualizarMenu);
    atualizarMenu();
  });
  document.addEventListener('click', () => document.querySelectorAll('.menuVisual.aberto').forEach((aberto) => aberto.classList.remove('aberto')));
}

inicializarMenusVisuais();