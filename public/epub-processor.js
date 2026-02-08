// ==================== 配置 ====================

// Google AI API Key - 从 localStorage 读取
let GOOGLE_AI_API_KEY = localStorage.getItem('google_ai_api_key') || '';

// 保存 API Key
window.saveApiKey = function(key) {
    GOOGLE_AI_API_KEY = key;
    localStorage.setItem('google_ai_api_key', key);
};

// 获取 API Key
window.getApiKey = function() {
    return GOOGLE_AI_API_KEY;
};

// 模型轮换计数器
let modelRotationCounter = 0;
let FREE_MODELS = [];
let modelsFetchPromise = null;

// ==================== 速率限制器 ====================

class RateLimiter {
    constructor() {
        this.maxRPM = 25;
        this.maxTPM = 14000;

        this.requestTimestamps = [];
        this.tokenTimestamps = [];
        this.dailyRequestCount = 0;
        this.dailyResetTime = null;

        this._initDailyReset();
    }

    _initDailyReset() {
        const now = Date.now();
        const tomorrow = new Date(now);
        tomorrow.setDate(tomorrow.getDate() + 1);
        tomorrow.setHours(0, 0, 0, 0);
        this.dailyResetTime = tomorrow.getTime();

        const timeUntilReset = this.dailyResetTime - now;
        setTimeout(() => {
            this.dailyRequestCount = 0;
            this._initDailyReset();
        }, timeUntilReset);
    }

    _cleanOldTimestamps(timestamps, windowMs) {
        const now = Date.now();
        const cutoff = now - windowMs;
        return timestamps.filter(t => t.time > cutoff);
    }

    canMakeRequest(estimatedTokens) {
        this._cleanOldTimestamps(this.requestTimestamps.map(t => ({time: t})), 60000);
        this._cleanOldTimestamps(this.tokenTimestamps, 60000);

        const currentRPM = this.requestTimestamps.length;
        const currentTPM = this.tokenTimestamps.reduce((sum, t) => sum + t.tokens, 0);

        console.log(`[RateLimiter] RPM=${currentRPM}/${this.maxRPM}, TPM=${currentTPM}/${this.maxTPM}`);

        if (currentRPM >= this.maxRPM) {
            console.warn('[RateLimiter] RPM limit reached');
            return false;
        }

        if (currentTPM + estimatedTokens > this.maxTPM) {
            console.warn('[RateLimiter] TPM limit would be exceeded');
            return false;
        }

        return true;
    }

    recordRequest(estimatedTokens) {
        const now = Date.now();
        this.requestTimestamps.push(now);
        this.tokenTimestamps.push({ tokens: estimatedTokens, time: now });
        this.dailyRequestCount++;
    }

    getWaitTime(estimatedTokens) {
        const currentRPM = this._cleanOldTimestamps(this.requestTimestamps.map(t => ({time: t})), 60000).length;
        const currentTPM = this._cleanOldTimestamps(this.tokenTimestamps, 60000)
            .reduce((sum, t) => sum + t.tokens, 0);

        if (currentRPM >= this.maxRPM) {
            const oldestRequest = Math.min(...this.requestTimestamps);
            return Math.max(0, oldestRequest + 60000 + 100 - Date.now());
        }

        if (currentTPM + estimatedTokens > this.maxTPM) {
            const oldestToken = Math.min(...this.tokenTimestamps.map(t => t.time));
            return Math.max(0, oldestToken + 60000 + 100 - Date.now());
        }

        return 1000;
    }

    async waitUntilAllowed(estimatedTokens) {
        while (!this.canMakeRequest(estimatedTokens)) {
            const waitTime = this.getWaitTime(estimatedTokens);
            if (waitTime > 0) {
                console.log(`[RateLimiter] Waiting ${Math.round(waitTime / 1000)}s...`);
                await new Promise(resolve => setTimeout(resolve, waitTime));
            } else {
                break;
            }
        }
    }

    reset() {
        this.requestTimestamps = [];
        this.tokenTimestamps = [];
        this.dailyRequestCount = 0;
    }
}

const rateLimiter = new RateLimiter();

// ==================== Token 估算 ====================

function estimateTokens(text) {
    const englishChars = Array.from(text).filter(c => c.charCodeAt(0) < 128).length;
    const chineseChars = text.length - englishChars;
    let baseTokens = Math.floor(englishChars / 4 + chineseChars / 1.5);
    if (text.includes('<') && text.includes('>')) {
        baseTokens = Math.floor(baseTokens * 1.3);
    }
    return baseTokens;
}

// ==================== 模型获取 ====================

async function fetchGemmaModels() {
    if (modelsFetchPromise) {
        return await modelsFetchPromise;
    }

    if (FREE_MODELS.length > 0) {
        return FREE_MODELS;
    }

    modelsFetchPromise = (async () => {
        try {
            const response = await fetch(
                `https://generativelanguage.googleapis.com/v1beta/models?key=${GOOGLE_AI_API_KEY}`
            );

            if (!response.ok) {
                throw new Error(`Failed to fetch models: HTTP ${response.status}`);
            }

            const data = await response.json();

            const gemmaModels = [];
            if (data.models && Array.isArray(data.models)) {
                for (const model of data.models) {
                    const modelName = model.name || '';
                    const cleanName = modelName.replace(/^models\//, '');
                    if (cleanName.toLowerCase().includes('gemma')) {
                        gemmaModels.push(cleanName);
                    }
                }
            }

            gemmaModels.sort();

            if (gemmaModels.length === 0) {
                console.warn('No gemma models found. Using fallback models.');
                FREE_MODELS = ['gemma-2-4b-it', 'gemma-2-1b-it'];
            } else {
                FREE_MODELS = gemmaModels;
                console.log(`Found ${FREE_MODELS.length} gemma models:`, FREE_MODELS);
            }

            return FREE_MODELS;
        } catch (error) {
            console.error('Error fetching gemma models:', error);
            FREE_MODELS = ['gemma-2-4b-it', 'gemma-2-1b-it'];
            return FREE_MODELS;
        } finally {
            modelsFetchPromise = null;
        }
    })();

    return await modelsFetchPromise;
}

window.resetModelRotation = function() {
    modelRotationCounter = 0;
};

window.resetRateLimiter = function() {
    if (typeof rateLimiter !== 'undefined') {
        rateLimiter.reset();
        console.log('[RateLimiter] Reset');
    }
};

window.initializeGemmaModels = async function() {
    await fetchGemmaModels();
};

// ==================== 智能分块 ====================

function smartChunking(chapters, maxTokens = 8000) {
    const safeMaxTokens = Math.floor(maxTokens * 0.75);
    const chunks = [];

    for (const chapter of chapters) {
        const parser = new DOMParser();
        const doc = parser.parseFromString(chapter.content, 'text/html');
        const elements = doc.querySelectorAll('p, h1, h2, h3, h4, h5, h6, div, li, blockquote');

        let currentChunk = {
            chapters: [chapter.id],
            totalTokens: 0,
            htmlElements: [],
            isSplitChapter: true,
            originalHtml: chapter.content
        };

        elements.forEach(element => {
            const elementHtml = element.outerHTML;
            const elementTokens = estimateTokens(elementHtml);

            if (elementTokens > safeMaxTokens) {
                if (currentChunk.htmlElements.length > 0) {
                    chunks.push(currentChunk);
                    currentChunk = {
                        chapters: [chapter.id],
                        totalTokens: 0,
                        htmlElements: [],
                        isSplitChapter: true,
                        originalHtml: chapter.content
                    };
                }

                const elementText = element.textContent;
                const sentences = elementText.split('. ');
                let currentSentenceChunk = [];
                let currentSentenceTokens = 0;

                sentences.forEach(sentence => {
                    const sentenceWithHtml = `<p>${sentence}.</p>`;
                    const sentenceTokens = estimateTokens(sentenceWithHtml);

                    if (currentSentenceTokens + sentenceTokens > safeMaxTokens && currentSentenceChunk.length > 0) {
                        const tempHtml = '<p>' + currentSentenceChunk.join('. ') + '.</p>';
                        currentChunk.htmlElements.push(tempHtml);
                        currentChunk.totalTokens += currentSentenceTokens;

                        if (currentChunk.totalTokens > safeMaxTokens * 0.9) {
                            chunks.push(currentChunk);
                            currentChunk = {
                                chapters: [chapter.id],
                                totalTokens: 0,
                                htmlElements: [],
                                isSplitChapter: true,
                                originalHtml: chapter.content
                            };
                        }

                        currentSentenceChunk = [];
                        currentSentenceTokens = 0;
                    }

                    currentSentenceChunk.push(sentence);
                    currentSentenceTokens += sentenceTokens;
                });

                if (currentSentenceChunk.length > 0) {
                    const tempHtml = '<p>' + currentSentenceChunk.join('. ') + '.</p>';
                    currentChunk.htmlElements.push(tempHtml);
                    currentChunk.totalTokens += currentSentenceTokens;
                }
            } else {
                if (currentChunk.totalTokens + elementTokens > safeMaxTokens * 0.9 && currentChunk.htmlElements.length > 0) {
                    chunks.push(currentChunk);
                    currentChunk = {
                        chapters: [chapter.id],
                        totalTokens: 0,
                        htmlElements: [],
                        isSplitChapter: true,
                        originalHtml: chapter.content
                    };
                }

                currentChunk.htmlElements.push(elementHtml);
                currentChunk.totalTokens += elementTokens;
            }
        });

        if (currentChunk.htmlElements.length > 0) {
            chunks.push(currentChunk);
        }
    }

    return chunks;
}

// ==================== 翻译核心 ====================

async function translateChunkWithGoogleAI(_chunk, combinedText) {
    if (FREE_MODELS.length === 0) {
        await fetchGemmaModels();
    }

    if (FREE_MODELS.length === 0) {
        throw new Error('No gemma models available. Please check your API key and network connection.');
    }

    const estimatedTokens = estimateTokens(combinedText);
    await rateLimiter.waitUntilAllowed(estimatedTokens);

    const numModels = FREE_MODELS.length;
    let attempt = 0;
    let consecutiveRateLimitErrors = 0;

    while (true) {
        attempt++;

        const modelIndex = modelRotationCounter % numModels;
        const selectedModel = FREE_MODELS[modelIndex];
        modelRotationCounter++;

        try {
            console.log(`[Google AI] Attempt ${attempt} using model: ${selectedModel} (rate limit errors: ${consecutiveRateLimitErrors})`);

            await rateLimiter.waitUntilAllowed(estimatedTokens);

            const response = await fetch(
                `https://generativelanguage.googleapis.com/v1beta/models/${selectedModel}:generateContent?key=${GOOGLE_AI_API_KEY}`,
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        contents: [{
                            parts: [{
                                text: `你是一位专业的文学翻译家。请将以下英文文本翻译成简体中文。要求：1) 保持原文的语调和风格；2) 确保翻译准确流畅；3) 保留所有HTML标签和格式结构；4) 如果是章节标题，请适当翻译；5) 只翻译文本内容，不要修改HTML标签。只返回翻译后的内容，不要添加任何解释。\n\n${combinedText}`
                            }]
                        }],
                        generationConfig: {
                            temperature: 0.3,
                            topK: 40,
                            topP: 0.95,
                            maxOutputTokens: 8192
                        }
                    })
                }
            );

            rateLimiter.recordRequest(estimatedTokens);

            if (!response.ok) {
                let errorMessage = `HTTP ${response.status}`;
                try {
                    const errorData = await response.json();
                    errorMessage = errorData.error?.message || errorData.error?.status || errorMessage;
                    console.error('Google AI API Error detailed:', errorData);
                } catch (e) {
                    const errorText = await response.text();
                    console.error('Google AI API Error (non-JSON):', errorText);
                    errorMessage = errorText || errorMessage;
                }
                throw new Error(errorMessage);
            }

            const data = await response.json();

            if (!data.candidates || !Array.isArray(data.candidates) || data.candidates.length === 0) {
                console.error('No candidates in response:', data);
                throw new Error(`Invalid response format: No candidates found.`);
            }

            const candidate = data.candidates[0];

            if (candidate.finishReason) {
                if (candidate.finishReason === 'MAX_TOKENS') {
                    console.warn(`[Google AI] Response truncated due to MAX_TOKENS, but content is still valid.`);
                } else if (candidate.finishReason !== 'STOP') {
                    console.error('Candidate finish reason:', candidate.finishReason);
                    throw new Error(`Translation stopped: ${candidate.finishReason}`);
                }
            }

            const hasContentParts = candidate.content &&
                                   candidate.content.parts &&
                                   Array.isArray(candidate.content.parts) &&
                                   candidate.content.parts.length > 0;

            if (!hasContentParts) {
                console.log(`Empty response from API, returning empty string`);
                return '';
            }

            let translatedText = null;
            if (candidate.content && candidate.content.parts && candidate.content.parts[0] && candidate.content.parts[0].text) {
                translatedText = candidate.content.parts[0].text;
            } else if (candidate.text) {
                translatedText = candidate.text;
            }

            if (translatedText) {
                consecutiveRateLimitErrors = 0;
                return translatedText.trim();
            }

            throw new Error(`Invalid response format: Unable to extract text.`);
        } catch (error) {
            const errorMsg = error.message.toLowerCase();
            console.error(`[Google AI] Model ${selectedModel} failed (attempt ${attempt}): ${error.message}`);

            const isRateLimit = errorMsg.includes('rate_limit') ||
                               errorMsg.includes('429') ||
                               errorMsg.includes('quota') ||
                               errorMsg.includes('resource exhausted') ||
                               errorMsg.includes('exceeded');

            if (isRateLimit) {
                consecutiveRateLimitErrors++;

                let waitTime;
                if (consecutiveRateLimitErrors <= 2) {
                    waitTime = 30000;
                } else if (consecutiveRateLimitErrors <= 5) {
                    waitTime = 60000;
                } else if (consecutiveRateLimitErrors <= 10) {
                    waitTime = 120000;
                } else {
                    waitTime = 300000;
                }

                console.warn(`[Google AI] Rate limit hit (consecutive: ${consecutiveRateLimitErrors}), waiting ${Math.round(waitTime / 1000)}s...`);

                await new Promise(resolve => setTimeout(resolve, waitTime));
                continue;
            }

            const waitTime = Math.min(5000, 1000 * attempt);
            console.log(`[Google AI] Non-rate-limit error, waiting ${waitTime}ms before retry...`);
            await new Promise(resolve => setTimeout(resolve, waitTime));
        }
    }

    throw new Error('翻译失败：未知错误');
}

async function translateChunk(chunk) {
    const combinedText = chunk.htmlElements.join('\n\n');

    const textContent = chunk.htmlElements.map(el => {
        const parser = new DOMParser();
        const doc = parser.parseFromString(el, 'text/html');
        return doc.body.textContent || '';
    }).join('').trim();

    if (!textContent || textContent.length === 0) {
        console.log('Skipping empty chunk');
        return '';
    }

    const estimatedTokens = estimateTokens(combinedText);

    if (estimatedTokens > 8000) {
        const subChunks = splitChunkIfNeeded(chunk, 7000);
        if (subChunks.length > 1) {
            const translatedParts = [];
            for (const subChunk of subChunks) {
                const translated = await translateChunk(subChunk);
                translatedParts.push(translated);
            }
            return translatedParts.join('\n\n');
        }
    }

    return await translateChunkWithGoogleAI(chunk, combinedText);
}

function splitChunkIfNeeded(chunk, maxTokens = 8000) {
    const combinedText = chunk.htmlElements.join('\n\n');
    const estimatedTokens = estimateTokens(combinedText);

    if (estimatedTokens <= maxTokens) {
        return [chunk];
    }

    const midPoint = Math.floor(chunk.htmlElements.length / 2);
    const chunk1 = {
        chapters: chunk.chapters,
        totalTokens: 0,
        htmlElements: chunk.htmlElements.slice(0, midPoint),
        isSplitChapter: true,
        originalHtml: chunk.originalHtml || ''
    };
    chunk1.totalTokens = chunk1.htmlElements.reduce((sum, elem) => sum + estimateTokens(elem), 0);

    const chunk2 = {
        chapters: chunk.chapters,
        totalTokens: 0,
        htmlElements: chunk.htmlElements.slice(midPoint),
        isSplitChapter: true,
        originalHtml: chunk.originalHtml || ''
    };
    chunk2.totalTokens = chunk2.htmlElements.reduce((sum, elem) => sum + estimateTokens(elem), 0);

    const result = [];
    result.push(...splitChunkIfNeeded(chunk1, maxTokens));
    result.push(...splitChunkIfNeeded(chunk2, maxTokens));
    return result;
}

// ==================== EPUB 处理 ====================

async function processEpub(arrayBuffer) {
    const zip = await JSZip.loadAsync(arrayBuffer);
    const containerXml = await zip.file('META-INF/container.xml').async('string');

    const parser = new DOMParser();
    const containerDoc = parser.parseFromString(containerXml, 'text/xml');
    const rootfile = containerDoc.querySelector('rootfile');
    const opfPath = rootfile.getAttribute('full-path');

    const opfContent = await zip.file(opfPath).async('string');
    const opfDoc = parser.parseFromString(opfContent, 'text/xml');

    const manifestItems = {};
    const manifestElements = opfDoc.querySelector('manifest');
    if (manifestElements) {
        manifestElements.querySelectorAll('item').forEach(item => {
            const id = item.getAttribute('id');
            const href = item.getAttribute('href');
            manifestItems[id] = {
                id: id,
                href: href,
                mediaType: item.getAttribute('media-type')
            };
        });
    }

    const spineItems = [];
    const spineElement = opfDoc.querySelector('spine');
    if (spineElement) {
        spineElement.querySelectorAll('itemref').forEach(item => {
            spineItems.push(item.getAttribute('idref'));
        });
    }

    const chapters = [];
    const basePath = opfPath.substring(0, opfPath.lastIndexOf('/') + 1);

    for (const idref of spineItems) {
        const manifestItem = manifestItems[idref];
        if (!manifestItem || manifestItem.mediaType !== 'application/xhtml+xml') {
            continue;
        }

        const chapterPath = basePath + manifestItem.href;
        const chapterContent = await zip.file(chapterPath).async('string');

        const parser = new DOMParser();
        const chapterDoc = parser.parseFromString(chapterContent, 'text/html');
        const textContent = chapterDoc.body.textContent || '';
        const wordCount = textContent.split(/\s+/).length;

        chapters.push({
            id: idref,
            title: manifestItem.href,
            fileName: manifestItem.href,
            content: chapterContent,
            wordCount: wordCount,
            path: chapterPath
        });
    }

    const metadata = {};
    const metadataElement = opfDoc.querySelector('metadata');
    if (metadataElement) {
        const titleElement = metadataElement.querySelector('title, dc\\:title, [name="title"]');
        if (titleElement) {
            metadata.title = titleElement.textContent;
        }
        const creatorElement = metadataElement.querySelector('creator, dc\\:creator, [name="creator"]');
        if (creatorElement) {
            metadata.creator = creatorElement.textContent;
        }
    }

    return {
        zip: zip,
        chapters: chapters,
        metadata: metadata,
        opfPath: opfPath,
        basePath: basePath,
        manifestItems: manifestItems,
        spineItems: spineItems
    };
}

async function createTranslatedEpub(epubData, translatedChapters) {
    const zip = new JSZip();

    const allFiles = [];
    epubData.zip.forEach((relativePath, file) => {
        allFiles.push({ path: relativePath, file: file });
    });

    for (const { path, file } of allFiles) {
        const isChapterFile = epubData.chapters.some(ch => ch.path === path);
        if (!isChapterFile) {
            const content = await file.async('uint8array');
            zip.file(path, content);
        }
    }

    for (const chapter of epubData.chapters) {
        let chapterContent;
        if (translatedChapters[chapter.id]) {
            chapterContent = translatedChapters[chapter.id];
        } else {
            chapterContent = chapter.content;
        }
        zip.file(chapter.path, chapterContent);
    }

    const opfContent = await epubData.zip.file(epubData.opfPath).async('string');
    const parser = new DOMParser();
    const opfDoc = parser.parseFromString(opfContent, 'text/xml');

    const metadataElement = opfDoc.querySelector('metadata');
    if (metadataElement) {
        const titleElement = metadataElement.querySelector('title, dc\\:title');
        if (titleElement) {
            titleElement.textContent = (epubData.metadata.title || '翻译书籍') + ' (中文版)';
        } else {
            const title = opfDoc.createElementNS('http://purl.org/dc/elements/1.1/', 'dc:title');
            title.textContent = (epubData.metadata.title || '翻译书籍') + ' (中文版)';
            metadataElement.appendChild(title);
        }

        const languageElement = metadataElement.querySelector('language, dc\\:language');
        if (languageElement) {
            languageElement.textContent = 'zh-CN';
        } else {
            const language = opfDoc.createElementNS('http://purl.org/dc/elements/1.1/', 'dc:language');
            language.textContent = 'zh-CN';
            metadataElement.appendChild(language);
        }
    }

    const serializer = new XMLSerializer();
    const updatedOpfContent = serializer.serializeToString(opfDoc);
    zip.file(epubData.opfPath, updatedOpfContent);

    const metaInfFiles = ['META-INF/container.xml'];
    for (const filePath of metaInfFiles) {
        const file = epubData.zip.file(filePath);
        if (file) {
            const content = await file.async('uint8array');
            zip.file(filePath, content);
        }
    }

    return await zip.generateAsync({ type: 'arraybuffer', compression: 'DEFLATE' });
}
