// ==================== DOM 元素 ====================

const apiKeyInput = document.getElementById('apiKeyInput');
const saveKeyBtn = document.getElementById('saveKeyBtn');
const uploadArea = document.getElementById('uploadArea');
const fileInput = document.getElementById('fileInput');
const fileInfo = document.getElementById('fileInfo');
const fileName = document.querySelector('.file-name');
const removeFileBtn = document.getElementById('removeFileBtn');
const translateBtn = document.getElementById('translateBtn');
const progressSection = document.getElementById('progressSection');
const progressFill = document.getElementById('progressFill');
const progressMessage = document.getElementById('progressMessage');
const progressInfo = document.getElementById('progressInfo');
const downloadSection = document.getElementById('downloadSection');
const downloadBtn = document.getElementById('downloadBtn');
const errorSection = document.getElementById('errorSection');
const errorMessage = document.getElementById('errorMessage');

// ==================== 状态 ====================

let selectedFile = null;
let epubData = null;
let translatedChapters = {};
let totalChunks = 0;
let currentChunk = 0;

// ==================== 初始化 ====================

function init() {
    // 加载保存的 API Key
    const savedKey = window.getApiKey();
    if (savedKey) {
        apiKeyInput.value = savedKey;
    }

    setupEventListeners();
}

function setupEventListeners() {
    // API Key 保存
    saveKeyBtn.addEventListener('click', () => {
        const key = apiKeyInput.value.trim();
        if (key) {
            window.saveApiKey(key);
            showToast('API Key 已保存');
            updateTranslateButton();
        } else {
            showError('请输入有效的 API Key');
        }
    });

    apiKeyInput.addEventListener('input', updateTranslateButton);

    // 文件上传
    uploadArea.addEventListener('click', () => fileInput.click());

    uploadArea.addEventListener('dragover', (e) => {
        e.preventDefault();
        uploadArea.classList.add('dragover');
    });

    uploadArea.addEventListener('dragleave', () => {
        uploadArea.classList.remove('dragover');
    });

    uploadArea.addEventListener('drop', (e) => {
        e.preventDefault();
        uploadArea.classList.remove('dragover');
        if (e.dataTransfer.files.length > 0) {
            handleFileSelect(e.dataTransfer.files[0]);
        }
    });

    fileInput.addEventListener('change', (e) => {
        if (e.target.files.length > 0) {
            handleFileSelect(e.target.files[0]);
        }
    });

    removeFileBtn.addEventListener('click', clearFile);

    // 翻译按钮
    translateBtn.addEventListener('click', startTranslation);
}

// ==================== 文件处理 ====================

function handleFileSelect(file) {
    // 检查文件类型
    if (!file.name.endsWith('.epub')) {
        showError('请选择 EPUB 文件');
        return;
    }

    // 检查文件大小
    const maxSize = 20 * 1024 * 1024; // 20MB
    if (file.size > maxSize) {
        showError('文件大小超过 20MB');
        return;
    }

    selectedFile = file;

    // 更新 UI
    uploadArea.classList.add('hidden');
    fileInfo.classList.remove('hidden');
    fileName.textContent = `${file.name} (${formatFileSize(file.size)})`;

    updateTranslateButton();
}

function clearFile() {
    selectedFile = null;
    fileInput.value = '';
    uploadArea.classList.remove('hidden');
    fileInfo.classList.add('hidden');
    updateTranslateButton();
}

function formatFileSize(bytes) {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(2) + ' KB';
    return (bytes / (1024 * 1024)).toFixed(2) + ' MB';
}

function updateTranslateButton() {
    const hasKey = apiKeyInput.value.trim().length > 0;
    const hasFile = selectedFile !== null;
    translateBtn.disabled = !(hasKey && hasFile);
}

// ==================== 翻译流程 ====================

async function startTranslation() {
    // 重置状态
    hideError();
    translatedChapters = {};
    currentChunk = 0;

    // 禁用按钮
    translateBtn.disabled = true;
    translateBtn.textContent = '准备中...';

    // 显示进度
    progressSection.classList.remove('hidden');
    downloadSection.classList.add('hidden');

    try {
        // 初始化模型
        updateProgress(0, '获取可用模型...');
        await window.initializeGemmaModels();
        window.resetModelRotation();
        window.resetRateLimiter();

        // 读取 EPUB
        updateProgress(5, '读取 EPUB 文件...');
        const arrayBuffer = await selectedFile.arrayBuffer();
        epubData = await processEpub(arrayBuffer);

        updateProgress(10, `找到 ${epubData.chapters.length} 个章节，开始翻译...`);

        // 分块
        const allChunks = [];
        for (const chapter of epubData.chapters) {
            const chunks = smartChunking([chapter]);
            for (const chunk of chunks) {
                allChunks.push({ chapter: chapter, chunk: chunk });
            }
        }

        totalChunks = allChunks.length;

        // 按章节分组
        const chapterChunks = {};
        for (const item of allChunks) {
            if (!chapterChunks[item.chapter.id]) {
                chapterChunks[item.chapter.id] = [];
            }
            chapterChunks[item.chapter.id].push(item.chunk);
        }

        // 翻译所有章节
        for (const chapter of epubData.chapters) {
            const chunks = chapterChunks[chapter.id] || [];
            const translatedParts = [];

            for (let j = 0; j < chunks.length; j++) {
                currentChunk++;
                const progress = 10 + Math.floor((currentChunk / totalChunks) * 85);
                updateProgress(
                    progress,
                    `翻译中: ${currentChunk}/${totalChunks} (${chapter.title || chapter.id})`
                );

                const translated = await translateChunk(chunks[j]);
                if (translated && translated.trim().length > 0) {
                    translatedParts.push(translated);
                }
            }

            translatedChapters[chapter.id] = translatedParts.length > 0
                ? translatedParts.join('\n\n')
                : chapter.content;
        }

        // 生成 EPUB
        updateProgress(95, '生成翻译后的 EPUB...');
        const translatedEpub = await createTranslatedEpub(epubData, translatedChapters);

        updateProgress(100, '翻译完成！');

        // 显示下载按钮
        showDownloadButton(translatedEpub);

    } catch (error) {
        console.error('Translation error:', error);

        // 保存部分翻译
        const translatedCount = Object.keys(translatedChapters).length;
        if (epubData && translatedCount > 0) {
            console.log(`Translation stopped at chunk ${currentChunk}/${totalChunks}. Saving ${translatedCount} chapters...`);

            updateProgress(
                10 + Math.floor((currentChunk / totalChunks) * 85),
                `翻译中断，保存部分结果...`
            );

            try {
                const partialEpub = await createTranslatedEpub(epubData, translatedChapters);
                showDownloadButton(partialEpub, true);
                showError(`翻译在 ${currentChunk}/${totalChunks} 处停止: ${error.message}\n\n部分翻译已保存！(${translatedCount} 个章节)`);
            } catch (saveError) {
                showError(`翻译失败: ${error.message}`);
            }
        } else {
            showError(`翻译失败: ${error.message}`);
        }
    } finally {
        translateBtn.disabled = false;
        translateBtn.textContent = '开始翻译';
        updateTranslateButton();
    }
}

// ==================== UI 更新 ====================

function updateProgress(percent, message) {
    progressFill.style.width = `${percent}%`;
    progressMessage.textContent = message;
}

function showDownloadButton(blob, isPartial = false) {
    const url = URL.createObjectURL(new Blob([blob], { type: 'application/epub+zip' }));

    const baseName = selectedFile.name.replace('.epub', '');
    const suffix = isPartial ? `_partial_${currentChunk}of${totalChunks}` : '_translated';

    downloadBtn.href = url;
    downloadBtn.download = `${baseName}${suffix}.epub`;
    downloadSection.classList.remove('hidden');

    if (!isPartial) {
        progressInfo.textContent = '点击下方按钮下载翻译后的 EPUB';
    }
}

function showError(message) {
    errorMessage.textContent = message;
    errorSection.classList.remove('hidden');
}

function hideError() {
    errorSection.classList.add('hidden');
}

function showToast(message) {
    // 简单的 toast 提示
    const toast = document.createElement('div');
    toast.style.cssText = `
        position: fixed;
        bottom: 20px;
        left: 50%;
        transform: translateX(-50%);
        background: #323232;
        color: white;
        padding: 12px 24px;
        border-radius: 8px;
        z-index: 1000;
        font-size: 14px;
    `;
    toast.textContent = message;
    document.body.appendChild(toast);

    setTimeout(() => {
        toast.remove();
    }, 2000);
}

// ==================== 启动 ====================

// 检查 JSZip 是否加载
if (typeof JSZip === 'undefined') {
    showError('JSZip 库未加载，请刷新页面重试');
} else {
    init();
}
