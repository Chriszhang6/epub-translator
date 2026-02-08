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
const translationControls = document.getElementById('translationControls');
const pauseBtn = document.getElementById('pauseBtn');
const partialDownloadBtn = document.getElementById('partialDownloadBtn');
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
let allChunks = [];
let chapterChunks = {};
let isPaused = false;
let isTranslating = false;
let pauseResolver = null; // 用于暂停时等待恢复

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
    translateBtn.addEventListener('click', () => {
        if (isTranslating && isPaused) {
            resumeTranslation();
        } else {
            startTranslation();
        }
    });

    // 暂停/继续按钮
    pauseBtn.addEventListener('click', togglePause);

    // 部分下载按钮
    partialDownloadBtn.addEventListener('click', downloadPartialTranslation);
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

    // 重置翻译状态
    resetTranslationState();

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

    resetTranslationState();
    updateTranslateButton();
}

function resetTranslationState() {
    epubData = null;
    translatedChapters = {};
    totalChunks = 0;
    currentChunk = 0;
    allChunks = [];
    chapterChunks = {};
    isPaused = false;
    isTranslating = false;
    pauseResolver = null;

    // 隐藏进度相关 UI
    progressSection.classList.add('hidden');
    translationControls.classList.add('hidden');
    downloadSection.classList.add('hidden');
    hideError();
}

function formatFileSize(bytes) {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(2) + ' KB';
    return (bytes / (1024 * 1024)).toFixed(2) + ' MB';
}

function updateTranslateButton() {
    const hasKey = apiKeyInput.value.trim().length > 0;
    const hasFile = selectedFile !== null;

    if (isTranslating && isPaused) {
        translateBtn.disabled = false;
        translateBtn.textContent = '▶️ 继续翻译';
    } else if (isTranslating) {
        translateBtn.disabled = true;
        translateBtn.textContent = '翻译中...';
    } else {
        translateBtn.disabled = !(hasKey && hasFile);
        translateBtn.textContent = '开始翻译';
    }
}

// ==================== 暂停/继续控制 ====================

function togglePause() {
    if (isPaused) {
        resumeTranslation();
    } else {
        pauseTranslation();
    }
}

function pauseTranslation() {
    isPaused = true;
    pauseBtn.textContent = '▶️ 继续翻译';
    progressMessage.textContent = `已暂停 (${currentChunk}/${totalChunks})`;
    progressInfo.textContent = '点击"继续翻译"恢复';

    updateTranslateButton();
}

function resumeTranslation() {
    isPaused = false;
    pauseBtn.textContent = '⏸️ 暂停翻译';
    progressMessage.textContent = `翻译中: ${currentChunk}/${totalChunks}`;
    progressInfo.textContent = '点击"暂停翻译"可以随时暂停';

    updateTranslateButton();

    // 如果有等待中的 resolver，唤醒它
    if (pauseResolver) {
        pauseResolver();
        pauseResolver = null;
    }
}

// 检查是否暂停的辅助函数
async function checkPaused() {
    if (isPaused) {
        // 创建一个 Promise 来等待恢复
        await new Promise(resolve => {
            pauseResolver = resolve;
        });
    }
}

// ==================== 部分下载 ====================

async function downloadPartialTranslation() {
    const translatedCount = Object.keys(translatedChapters).length;

    if (!epubData || translatedCount === 0) {
        showError('还没有翻译任何内容');
        return;
    }

    try {
        updateProgress(
            10 + Math.floor((currentChunk / totalChunks) * 85),
            `生成部分翻译...`
        );

        const partialEpub = await createTranslatedEpub(epubData, translatedChapters);

        const url = URL.createObjectURL(new Blob([partialEpub], { type: 'application/epub+zip' }));
        const baseName = selectedFile.name.replace('.epub', '');
        const filename = `${baseName}_partial_${currentChunk}of${totalChunks}.epub`;

        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        a.click();
        URL.revokeObjectURL(url);

        showToast(`已保存 ${translatedCount} 个章节的翻译`);
    } catch (error) {
        console.error('Partial download error:', error);
        showError(`保存失败: ${error.message}`);
    }
}

// ==================== 翻译流程 ====================

async function startTranslation() {
    // 如果是继续翻译，不需要重新初始化
    if (!isTranslating) {
        // 首次开始翻译
        hideError();
        translatedChapters = {};
        currentChunk = 0;
        isPaused = false;
        isTranslating = true;

        // 禁用按钮
        translateBtn.disabled = true;
        translateBtn.textContent = '准备中...';

        // 显示进度
        progressSection.classList.remove('hidden');
        translationControls.classList.remove('hidden');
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
            allChunks = [];
            for (const chapter of epubData.chapters) {
                const chunks = smartChunking([chapter]);
                for (const chunk of chunks) {
                    allChunks.push({ chapter: chapter, chunk: chunk });
                }
            }

            totalChunks = allChunks.length;

            // 按章节分组
            chapterChunks = {};
            for (const item of allChunks) {
                if (!chapterChunks[item.chapter.id]) {
                    chapterChunks[item.chapter.id] = [];
                }
                chapterChunks[item.chapter.id].push(item.chunk);
            }

            // 更新 UI 状态
            isTranslating = true;
            updateTranslateButton();
            pauseBtn.textContent = '⏸️ 暂停翻译';

        } catch (error) {
            console.error('Initialization error:', error);
            showError(`初始化失败: ${error.message}`);
            resetTranslationState();
            updateTranslateButton();
            return;
        }
    }

    // 翻译所有章节
    try {
        for (const chapter of epubData.chapters) {
            const chunks = chapterChunks[chapter.id] || [];
            const translatedParts = [];

            for (let j = 0; j < chunks.length; j++) {
                // 检查是否暂停
                await checkPaused();

                currentChunk++;
                const progress = 10 + Math.floor((currentChunk / totalChunks) * 85);
                updateProgress(
                    progress,
                    `翻译中: ${currentChunk}/${totalChunks} (${chapter.title || chapter.id})`
                );

                try {
                    const translated = await translateChunk(chunks[j]);
                    if (translated && translated.trim().length > 0) {
                        translatedParts.push(translated);
                    }
                } catch (chunkError) {
                    console.error(`Chunk translation error:`, chunkError);
                    // 单个 chunk 失败不中断整体翻译
                    progressInfo.textContent = `警告: 部分 chunk 翻译失败，继续...`;
                }
            }

            translatedChapters[chapter.id] = translatedParts.length > 0
                ? translatedParts.join('\n\n')
                : chapter.content;
        }

        // 翻译完成
        isTranslating = false;
        translationControls.classList.add('hidden');

        // 生成 EPUB
        updateProgress(95, '生成翻译后的 EPUB...');
        const translatedEpub = await createTranslatedEpub(epubData, translatedChapters);

        updateProgress(100, '翻译完成！');

        // 显示下载按钮
        showDownloadButton(translatedEpub);

    } catch (error) {
        console.error('Translation error:', error);
        isTranslating = false;
        translationControls.classList.add('hidden');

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
        isTranslating = false;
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
