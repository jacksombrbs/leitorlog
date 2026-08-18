// Configuração do IndexedDB
const dbName = "RipLogDB";
const dbVersion = 7;
const storeName = "jobs";
let db;
let allJobsCache = [];

// Inicialização do Banco de Dados Local
function initDB() {
    const request = indexedDB.open(dbName, dbVersion);

    request.onerror = (event) => {
        console.error("Erro ao abrir banco de dados:", event.target.error);
    };

    request.onsuccess = (event) => {
        db = event.target.result;
        loadJobsFromDB();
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

// Salvar novos registros
function saveJobsToDB(jobs) {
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
        loadJobsFromDB();
    };
}

// Carregar registros do banco
function loadJobsFromDB() {
    const transaction = db.transaction([storeName], "readonly");
    const objectStore = transaction.objectStore(storeName);
    const request = objectStore.getAll();

    request.onsuccess = (event) => {
        allJobsCache = event.target.result;
        applyFilters();
    };
}

// Limpar banco
function clearDB() {
    if (confirm("Tem certeza de que deseja apagar todo o histórico acumulado?")) {
        const transaction = db.transaction([storeName], "readwrite");
        const objectStore = transaction.objectStore(storeName);
        objectStore.clear();
        transaction.oncomplete = () => {
            loadJobsFromDB();
        };
    }
}

// Eventos
document.getElementById('logFileInput').addEventListener('change', handleFileUpload);
document.getElementById('clearDbBtn').addEventListener('click', clearDB);
document.getElementById('startDate').addEventListener('change', applyFilters);
document.getElementById('endDate').addEventListener('change', applyFilters);
document.getElementById('processFilter').addEventListener('change', applyFilters);
document.getElementById('machineFilter').addEventListener('change', applyFilters);
document.getElementById('resetFiltersBtn').addEventListener('click', resetFilters);
document.getElementById('printReportBtn').addEventListener('click', printFilteredReport);
let currentFilteredJobs = [];

// ---------------------------------------------------
// 1. FUNÇÃO DE UPLOAD
// ---------------------------------------------------
function handleFileUpload(event) {
    const file = event.target.files[0];
    if (!file) return;

    const selectedMachine = document.getElementById('machineSelectImport').value;
    const display = document.getElementById('fileNameDisplay');
    
    display.innerHTML = `<strong style="color: #007bff;">Carregando arquivo... Aguarde.</strong>`;

    const reader = new FileReader();
    
    reader.onload = function(e) {
        setTimeout(() => {
            const htmlString = decodeLogBuffer(e.target.result);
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

            parseTablesInBatches(validTables, selectedMachine, display, file.name, function(parsedJobs) {
                saveJobsToDB(parsedJobs);
                event.target.value = '';
            });
        }, 100);
    };
    
    reader.readAsArrayBuffer(file);
}

function decodeLogBuffer(buffer) {
    const bytes = new Uint8Array(buffer);
    const probe = new TextDecoder('ascii').decode(bytes.slice(0, 8192)).toLowerCase();
    let encoding = 'utf-8';
    if (/charset\s*=\s*(?:windows-1252|iso-8859-1|latin1)/i.test(probe)) encoding = 'windows-1252';
    try { return new TextDecoder(encoding).decode(bytes); }
    catch (_) { return new TextDecoder('utf-8').decode(bytes); }
}

// ---------------------------------------------------
// 2. FUNÇÃO DE LEITURA EM LOTES
// ---------------------------------------------------
function parseTablesInBatches(tablesArray, machine, displayElement, fileName, onComplete) {
    const jobs = [];
    let currentIndex = 0;
    const batchSize = 250; 

    function processNextBatch() {
        const end = Math.min(currentIndex + batchSize, tablesArray.length);

        for (let i = currentIndex; i < end; i++) {
            const table = tablesArray[i];
            const job = parseSingleDOMTable(table, machine);
            if (job) jobs.push(job);
        }

        currentIndex = end;

        if (currentIndex < tablesArray.length) {
            const percent = ((currentIndex / tablesArray.length) * 100).toFixed(1);
            displayElement.innerHTML = `<strong style="color: #007bff;">Extraindo dados... (${percent}%)</strong>`;
            setTimeout(processNextBatch, 0);
        } else {
            displayElement.innerHTML = `<strong style="color: #28a745;">Importação concluída: ${fileName}</strong>`;
            onComplete(jobs);
        }
    }

    processNextBatch();
}

// ---------------------------------------------------
// 3. PARSER DE TABELA (Baseado em Regex, ignora tags HTML falhas)
// ---------------------------------------------------
function parseSingleDOMTable(table, machine) {
    const rawText = cleanText(table.textContent);
    const normalizedText = normalizeText(rawText).toLowerCase();
    const header = normalizeText(table.querySelector('h1')?.textContent || '').toLowerCase();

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
        const key = normalizeText(cells[0].textContent).toLowerCase();
        const value = cleanText(cells[1].textContent);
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
        job.dataObjeto = parseLogDate(job.dataHoraInicio);
        job.metrosCorridos = calculateRunningMeters(job.dimensaoOriginal, job.copias);
        return job;
    }
    return null;
}

// ---------------------------------------------------
// FUNÇÕES DE UTILIDADE E FILTROS
// ---------------------------------------------------
function resetFilters() {
    document.getElementById('startDate').value = '';
    document.getElementById('endDate').value = '';
    document.getElementById('processFilter').value = 'todos';
    document.getElementById('machineFilter').value = 'todas';
    applyFilters();
}

function cleanText(str) {
    if (!str) return '';
    return str.replace(/&nbsp;/g, ' ').replace(/\u00A0/g, ' ').replace(/\s+/g, ' ').trim();
}

function normalizeText(str) {
    return cleanText(str).normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

function calculateRunningMeters(dimStr, copies) {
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

function parseLogDate(dateStr) {
    if (!dateStr) return null;
    
    const brMatch = dateStr.match(/(\d{2})\/(\d{2})\/(\d{4})(?:\s+(\d{2}):(\d{2})(?::(\d{2}))?)?/);
    if (brMatch) {
        const [, day, month, year, hours = 0, minutes = 0, seconds = 0] = brMatch;
        return new Date(year, month - 1, day, hours, minutes, seconds);
    }

    const parsed = new Date(dateStr);
    return isNaN(parsed.getTime()) ? null : parsed;
}

function applyFilters() {
    const startDateVal = document.getElementById('startDate').value;
    const endDateVal = document.getElementById('endDate').value;
    const processVal = document.getElementById('processFilter').value;
    const machineVal = document.getElementById('machineFilter').value;

    let startDate = startDateVal ? new Date(startDateVal + "T00:00:00") : null;
    let endDate = endDateVal ? new Date(endDateVal + "T23:59:59") : null;

    const filteredJobs = allJobsCache.filter(job => {
        const jobDate = parseLogDate(job.dataHoraInicio);

        if (startDate && jobDate && jobDate < startDate) return false;
        if (endDate && jobDate && jobDate > endDate) return false;
        if (processVal !== 'todos' && job.tipoProcesso !== processVal) return false;
        if (machineVal !== 'todas' && job.maquina !== machineVal) return false;

        return true;
    });

    currentFilteredJobs = filteredJobs;
    updateUI(filteredJobs);
}


function escapeHtml(value) {
    return String(value ?? '-').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
}

function printFilteredReport() {
    const jobs = currentFilteredJobs;
    const start = document.getElementById('startDate').value || 'não informado';
    const end = document.getElementById('endDate').value || 'não informado';
    const machine = document.getElementById('machineFilter').selectedOptions[0].textContent;
    const process = document.getElementById('processFilter').selectedOptions[0].textContent;
    const totalMeters = jobs.filter(j => j.tipoProcesso === 'Impressão' && !j.isAbortado)
        .reduce((sum, j) => sum + (j.metrosCorridos || 0), 0);
    const rows = jobs.slice().reverse().map(job => `
        <tr><td>${escapeHtml(job.maquina)}</td><td>${escapeHtml(job.arquivo)}</td>
        <td>${escapeHtml(job.dataHoraInicio)}</td><td>${escapeHtml(job.dataHoraFim)}</td>
        <td>${escapeHtml(job.tipoProcesso)}</td><td>${job.isAbortado ? 'Abortado' : 'Concluído'}</td>
        <td>${escapeHtml(job.dimensaoOriginal)}</td><td>${escapeHtml(job.copias)}</td>
        <td>${job.tipoProcesso === 'Impressão' ? (job.metrosCorridos || 0).toFixed(2) + ' m' : '-'}</td></tr>`).join('');
    const report = `<!doctype html><html lang="pt-BR"><head><meta charset="UTF-8"><title>Relatório de Impressão</title>
    <style>@page{size:landscape;margin:12mm}body{font-family:Arial,sans-serif;color:#222}h1{font-size:20px;margin:0 0 8px}p{font-size:11px;margin:3px 0}.summary{margin:12px 0;font-weight:bold}table{border-collapse:collapse;width:100%;font-size:9px}th,td{border:1px solid #bbb;padding:5px;text-align:left}th{background:#e9eef5}tr:nth-child(even){background:#f7f7f7}@media print{.no-print{display:none}}</style></head><body>
    <h1>Relatório de Impressão e RIP</h1><p>Gerado em: ${new Date().toLocaleString('pt-BR')}</p>
    <p>Período: ${escapeHtml(start)} até ${escapeHtml(end)} | Máquina: ${escapeHtml(machine)} | Processo: ${escapeHtml(process)}</p>
    <div class="summary">Registros: ${jobs.length} | Metros impressos concluídos: ${totalMeters.toFixed(2)} m</div>
    <table><thead><tr><th>Máquina</th><th>Arquivo</th><th>Início</th><th>Fim</th><th>Processo</th><th>Status</th><th>Dimensões</th><th>Cóp.</th><th>Metros</th></tr></thead><tbody>${rows || '<tr><td colspan="9">Nenhum registro encontrado para os filtros selecionados.</td></tr>'}</tbody></table>
    <script>window.onload=()=>window.print();</script></body></html>`;
    const win = window.open('', '_blank');
    if (!win) { alert('Permita pop-ups para gerar o relatório.'); return; }
    win.document.open(); win.document.write(report); win.document.close();
}

function updateUI(jobs) {
    const tbody = document.getElementById('jobsTableBody');
    tbody.innerHTML = '';

    let totalMetrosImpressos = 0;
    let countImpressao = 0;
    let countAbortadas = 0;
    let countRip = 0;

    const reversedJobs = [...jobs].reverse();

    reversedJobs.forEach(job => {
        const isPrint = job.tipoProcesso === "Impressão";
        
        let statusBadge = "";
        let classMetros = "";

        if (job.isAbortado) {
            statusBadge = `<span class="badge badge-aborted">Abortado</span>`;
            classMetros = "strike-through";
            countAbortadas++;
        } else {
            statusBadge = `<span class="badge badge-success">Concluído</span>`;
            if (isPrint) {
                totalMetrosImpressos += job.metrosCorridos || 0;
                countImpressao++;
            } else {
                countRip++;
            }
        }

        const tr = document.createElement('tr');
        const procClass = isPrint ? "badge-print" : "badge-rip";

        tr.innerHTML = `
            <td><strong>${job.maquina || '-'}</strong></td>
            <td class="file-name">${job.arquivo}</td>
            <td>${job.dataHoraInicio || '-'}</td>
            <td>${job.dataHoraFim || '-'}</td>
            <td><span class="badge ${procClass}">${job.tipoProcesso}</span></td>
            <td>${statusBadge}</td>
            <td>${job.dimensaoOriginal || '-'}</td>
            <td>${job.copias}</td>
            <td class="${classMetros}">${isPrint ? (job.metrosCorridos || 0).toFixed(2) + ' m' : '-'}</td>
        `;
        tbody.appendChild(tr);
    });

    document.getElementById('totalMetragem').textContent = `${totalMetrosImpressos.toFixed(2)} m`;
    document.getElementById('totalJobs').textContent = countImpressao;
    document.getElementById('totalAbortadas').textContent = countAbortadas;
    document.getElementById('totalRipJobs').textContent = countRip;
}

window.onload = initDB;