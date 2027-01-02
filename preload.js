// 红果短剧 9.4 正式发行：桌面桥接入口，版本及发行状态见 package.json。
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  getPublicDetails: (seriesId, vid) => ipcRenderer.invoke('get-public-details', seriesId, vid),
  getEpisodeComments: options => ipcRenderer.invoke('get-episode-comments', options),
  getEpisodeDanmaku: options => ipcRenderer.invoke('get-episode-danmaku', options),
  onTextExportDone: cb => {
    const listener = (_event, data) => cb(data);
    ipcRenderer.on('text-export-done', listener);
    return () => ipcRenderer.removeListener('text-export-done', listener);
  },
  onTextExportProgress: cb => {
    const listener = (_event, data) => cb(data);
    ipcRenderer.on('text-export-progress', listener);
    return () => ipcRenderer.removeListener('text-export-progress', listener);
  },
  setStealthMode: enabled => ipcRenderer.invoke('set-stealth-mode', enabled),
  getWindowOpacity: () => ipcRenderer.invoke('get-window-opacity'),
  setWindowOpacity: value => ipcRenderer.invoke('set-window-opacity', value),
  onWindowOpacityChanged: cb => {
    const listener = (_event, state) => cb(state);
    ipcRenderer.on('window-opacity-changed', listener);
    return () => ipcRenderer.removeListener('window-opacity-changed', listener);
  },
  getMousePassthrough: () => ipcRenderer.invoke('get-mouse-passthrough'),
  setMousePassthrough: enabled => ipcRenderer.invoke('set-mouse-passthrough', enabled),
  toggleMousePassthrough: () => ipcRenderer.invoke('toggle-mouse-passthrough'),
  setMousePassthroughKey: key => ipcRenderer.invoke('set-mouse-passthrough-key', key),
  onMousePassthroughState: cb => {
    const listener = (_event, state) => cb(state);
    ipcRenderer.on('mouse-passthrough-state', listener);
    return () => ipcRenderer.removeListener('mouse-passthrough-state', listener);
  },
  setKeepAwake: enabled => ipcRenderer.invoke('set-keep-awake', enabled),
  getPortraitFit: () => ipcRenderer.invoke('get-portrait-fit'),
  fitPortraitWindow: payload => ipcRenderer.invoke('fit-portrait-window', payload),
  onPortraitFitState: cb => {
    const listener = (_event, state) => cb(state);
    ipcRenderer.on('portrait-fit-state', listener);
    return () => ipcRenderer.removeListener('portrait-fit-state', listener);
  },
  onWindowLayoutChanged: cb => {
    const listener = (_event, mode) => cb(mode);
    ipcRenderer.on('window-layout-changed', listener);
    return () => ipcRenderer.removeListener('window-layout-changed', listener);
  },
  saveVideoScreenshot: payload => ipcRenderer.invoke('save-video-screenshot', payload),
  hideToTray: () => ipcRenderer.invoke('hide-to-tray'),
  setFloatingPlayerAspectRatio: (width, height) => ipcRenderer.send('floating-player-aspect-ratio', { width, height }),
  getBossKeyState: () => ipcRenderer.invoke('get-boss-key-state'),
  setBossKey: value => ipcRenderer.invoke('set-boss-key', value),
  onBossKeyState: cb => {
    const listener = (_event, state) => cb(state);
    ipcRenderer.on('boss-key-state', listener);
    return () => ipcRenderer.removeListener('boss-key-state', listener);
  },
  onStealthState: cb => {
    const listener = (_event, state) => cb(state);
    ipcRenderer.on('stealth-state', listener);
    return () => ipcRenderer.removeListener('stealth-state', listener);
  },
  // 应用信息 / 官网链接
  checkAnnouncements: options => ipcRenderer.invoke('check-announcements', options),
  getCurrentAnnouncement: () => ipcRenderer.invoke('get-current-announcement'),
  acknowledgeAnnouncement: payload => ipcRenderer.invoke('acknowledge-announcement', payload),
  dismissAnnouncement: payload => ipcRenderer.invoke('dismiss-announcement', payload),
  getAnnouncementPreferences: () => ipcRenderer.invoke('get-announcement-preferences'),
  setAnnouncementPreferences: patch => ipcRenderer.invoke('set-announcement-preferences', patch),
  onAnnouncementPreferences: cb => {
    const listener = (_event, preferences) => cb(preferences);
    ipcRenderer.on('announcement-preferences-changed', listener);
    return () => ipcRenderer.removeListener('announcement-preferences-changed', listener);
  },
  getSourcePackStatus: () => ipcRenderer.invoke('get-source-pack-status'),
  setSourcePackEnabled: enabled => ipcRenderer.invoke('set-source-pack-enabled', enabled),
  checkSourcePack: () => ipcRenderer.invoke('check-source-pack'),
  rollbackSourcePack: () => ipcRenderer.invoke('rollback-source-pack'),
  getPlaybackSourceOrder: () => ipcRenderer.invoke('get-playback-source-order'),
  setPlaybackSourceOrder: order => ipcRenderer.invoke('set-playback-source-order', order),
  testPlaybackSource: sourceId => ipcRenderer.invoke('test-playback-source', sourceId),
  onSourcePackStatus: cb => {
    const listener = (_event, status) => cb(status);
    ipcRenderer.on('source-pack-status', listener);
    return () => ipcRenderer.removeListener('source-pack-status', listener);
  },
  // AI 与本机 Agent 播放诊断自愈、本地受控桥接、策略导入与去重上传
  aiDetectEngines: () => ipcRenderer.invoke('ai-detect-engines'),
  aiListModels: agentId => ipcRenderer.invoke('ai-list-models', agentId),
  aiListOpenRouterModels: () => ipcRenderer.invoke('ai-list-openrouter-models'),
  aiLoadModel: (agentId, model) => ipcRenderer.invoke('ai-load-model', agentId, model),
  aiGetConfig: () => ipcRenderer.invoke('ai-get-config'),
  aiSaveConfig: payload => ipcRenderer.invoke('ai-save-config', payload),
  aiTestEngine: draft => ipcRenderer.invoke('ai-test-engine', draft),
  aiDiagnoseStrategy: options => ipcRenderer.invoke('ai-diagnose-strategy', options),
  getSynopsisTranslationInfo: () => ipcRenderer.invoke('synopsis-translation-info'),
  translateSynopsis: payload => ipcRenderer.invoke('translate-synopsis', payload),
  aiCancelDiagnose: () => ipcRenderer.invoke('ai-diagnose-cancel'),
  onAiDiagnoseProgress: cb => {
    const listener = (_event, progress) => cb(progress);
    ipcRenderer.on('ai-diagnose-progress', listener);
    return () => ipcRenderer.removeListener('ai-diagnose-progress', listener);
  },
  strategyTestCandidate: payload => ipcRenderer.invoke('strategy-test-candidate', payload),
  strategyApplyOverride: payload => ipcRenderer.invoke('strategy-apply-override', payload),
  strategyRestoreOfficial: () => ipcRenderer.invoke('strategy-restore-official'),
  strategyGetWorkspace: () => ipcRenderer.invoke('strategy-get-workspace'),
  strategyBuildExternalPrompt: options => ipcRenderer.invoke('strategy-build-external-prompt', options),
  strategySaveCustom: payload => ipcRenderer.invoke('strategy-save-custom', payload),
  strategyDeleteCustom: id => ipcRenderer.invoke('strategy-delete-custom', id),
  strategyParseImport: input => ipcRenderer.invoke('strategy-parse-import', input),
  strategyPickImportFile: () => ipcRenderer.invoke('strategy-pick-import-file'),
  strategyCheckDuplicate: payload => ipcRenderer.invoke('strategy-check-duplicate', payload),
  strategyUpload: payload => ipcRenderer.invoke('strategy-upload', payload),
  strategyGetPendingDraft: () => ipcRenderer.invoke('strategy-get-pending-draft'),
  strategyDismissPendingDraft: () => ipcRenderer.invoke('strategy-dismiss-pending-draft'),
  localBridgeStatus: () => ipcRenderer.invoke('local-bridge-status'),
  localBridgeStart: () => ipcRenderer.invoke('local-bridge-start'),
  localBridgeStop: () => ipcRenderer.invoke('local-bridge-stop'),
  localBridgeRotateToken: () => ipcRenderer.invoke('local-bridge-rotate-token'),
  onStrategyDraftReceived: cb => {
    const listener = (_event, draft) => cb(draft);
    ipcRenderer.on('strategy-draft-received', listener);
    return () => ipcRenderer.removeListener('strategy-draft-received', listener);
  },
  onLocalBridgeStatus: cb => {
    const listener = (_event, status) => cb(status);
    ipcRenderer.on('local-bridge-status', listener);
    return () => ipcRenderer.removeListener('local-bridge-status', listener);
  },
  checkAppUpdate: () => ipcRenderer.invoke('check-app-update'),
  openAppUpdate: () => ipcRenderer.invoke('open-app-update'),
  openDownloadPage: () => ipcRenderer.invoke('open-download-page'),
  getAppUpdateState: () => ipcRenderer.invoke('get-app-update-state'),
  downloadAppUpdate: () => ipcRenderer.invoke('download-app-update'),
  cancelAppUpdate: () => ipcRenderer.invoke('cancel-app-update'),
  installAppUpdate: () => ipcRenderer.invoke('install-app-update'),
  onAppUpdateState: (cb) => {
    const listener = (_event, state) => cb(state);
    ipcRenderer.on('app-update-state', listener);
    return () => ipcRenderer.removeListener('app-update-state', listener);
  },
  onAppUpdatePreference: cb => {
    const listener = (_event, enabled) => cb(enabled);
    ipcRenderer.on('app-update-preference', listener);
    return () => ipcRenderer.removeListener('app-update-preference', listener);
  },
  getAppInfo: () => ipcRenderer.invoke('get-app-info'),
  getPlaybackGpuState: () => ipcRenderer.invoke('get-playback-gpu-state'),
  onPlaybackGpuState: cb => {
    const listener = (_event, state) => cb(state);
    ipcRenderer.on('playback-gpu-state', listener);
    return () => ipcRenderer.removeListener('playback-gpu-state', listener);
  },
  setInterfaceLanguage: language => ipcRenderer.invoke('set-interface-language', language),
  openExternalUrl: (url) => ipcRenderer.invoke('open-external-url', url),


  // 红果解析与下载
  hongguoResolve: (input) => ipcRenderer.invoke('hongguo-resolve', input),
  hongguoDownloadBatch: (payload) => ipcRenderer.invoke('hongguo-download-batch', payload),
  exportDanmakuOnly: (payload) => ipcRenderer.invoke('export-danmaku-only', payload),
  pauseTextExport: (requestId) => ipcRenderer.invoke('pause-text-export', requestId),
  resumeTextExport: (requestId) => ipcRenderer.invoke('resume-text-export', requestId),
  cancelTextExport: (requestId) => ipcRenderer.invoke('cancel-text-export', requestId),
  downloadSeriesToNas: (seriesId, quality, options) => ipcRenderer.invoke('download-series-to-nas', seriesId, quality, options),
  onNasExportDone: cb => {
    const listener = (_event, data) => cb(data);
    ipcRenderer.on('nas-export-done', listener);
    return () => ipcRenderer.removeListener('nas-export-done', listener);
  },

  // 搜索（内嵌浏览器嗅探）
  searchSuggest: (keyword) => ipcRenderer.invoke('search-suggest', keyword),
  resolveShareLink: (text) => ipcRenderer.invoke('resolve-share-link', text),
  generateShareLink: (payload) => ipcRenderer.invoke('generate-share-link', payload),
  dislikeSeries: (seriesId, disliked) => ipcRenderer.invoke('dislike-series', seriesId, disliked),
  saveTastePreferences: (payload) => ipcRenderer.invoke('save-taste-preferences', payload),
  searchSeries: (keyword, options) => ipcRenderer.invoke('search-series', keyword, options),
  onSearchSeriesUpdate: (cb) => {
    const listener = (_event, payload) => cb(payload);
    ipcRenderer.on('search-series-update', listener);
    return () => ipcRenderer.removeListener('search-series-update', listener);
  },
  searchSeriesMore: (keyword, options) => ipcRenderer.invoke('search-series-more', keyword, options),
  findSeriesSequels: (seriesId, options) => ipcRenderer.invoke('find-series-sequels', seriesId, options),
  searchResolve: (seriesId, options) => ipcRenderer.invoke('search-resolve', seriesId, options),
  searchWindowShow: (visible, sourceUrl) => ipcRenderer.invoke('search-window-show', visible, sourceUrl),
  getSeriesList: (options) => ipcRenderer.invoke('get-series-list', options),
  forgetSeries: (seriesId, options) => ipcRenderer.invoke('forget-series', seriesId, options),
  forgetAllSeries: (options) => ipcRenderer.invoke('forget-all-series', options),
  removeWatchHistory: (seriesId) => ipcRenderer.invoke('remove-watch-history', seriesId),
  cleanupWatchedEpisode: (seriesId, vidIndex) => ipcRenderer.invoke('cleanup-watched-episode', seriesId, vidIndex),
  removeSeries: (seriesId) => ipcRenderer.invoke('remove-series', seriesId),
  purgeEmptySeries: () => ipcRenderer.invoke('purge-empty-series'),
  restoreDismissedSeries: () => ipcRenderer.invoke('restore-dismissed-series'),
  dismissedCount: () => ipcRenderer.invoke('dismissed-count'),
  rescanDownloads: () => ipcRenderer.invoke('rescan-downloads'),

  // 在线播放（内存或临时磁盘缓存 + 自定义流协议）
  prepareOnlinePlay: (payload) => ipcRenderer.invoke('prepare-online-play', payload),
  promoteOnlinePlay: (payload) => ipcRenderer.invoke('promote-online-play', payload),
  releaseOnlinePlay: (payload) => ipcRenderer.invoke('release-online-play', payload),
  onlineCacheStatus: () => ipcRenderer.invoke('online-cache-status'),
  discoverCastDevices: () => ipcRenderer.invoke('discover-cast-devices'),
  startCasting: payload => ipcRenderer.invoke('start-casting', payload),
  controlCasting: action => ipcRenderer.invoke('control-casting', action),
  clearSeriesPlaybackCache: seriesId => ipcRenderer.invoke('clear-series-playback-cache', seriesId),
  clearOnlineCache: () => ipcRenderer.invoke('clear-online-cache'),
  onOnlinePlayProgress: (cb) => {
    const listener = (_e, data) => cb(data);
    ipcRenderer.on('online-play-progress', listener);
    return () => ipcRenderer.removeListener('online-play-progress', listener);
  },

  // 兼容模式（HEVC -> H.264 转码，解决「黑屏有声」）
  transcodeForPlayback: (payload) => ipcRenderer.invoke('transcode-for-playback', payload),
  promoteTranscodeForPlayback: (payload) => ipcRenderer.invoke('promote-transcode-for-playback', payload),
  prepareGroupMovie: payload => ipcRenderer.invoke('prepare-group-movie', payload),
  releaseGroupMovie: id => ipcRenderer.invoke('release-group-movie', id),
  checkCompatCache: (payload) => ipcRenderer.invoke('check-compat-cache', payload),
  cancelTranscodeForPlayback: (payload) => ipcRenderer.invoke('cancel-transcode-for-playback', payload),
  compatCacheStatus: () => ipcRenderer.invoke('compat-cache-status'),
  clearCompatCache: () => ipcRenderer.invoke('clear-compat-cache'),
  appCacheStatus: () => ipcRenderer.invoke('app-cache-status'),
  clearAppCache: (target = 'all') => ipcRenderer.invoke('clear-app-cache', target),
  decodeCapability: () => ipcRenderer.invoke('decode-capability'),
  onTranscodeProgress: (cb) => {
    const listener = (_e, data) => cb(data);
    ipcRenderer.on('transcode-progress', listener);
    return () => ipcRenderer.removeListener('transcode-progress', listener);
  },

  // 浏览（分类页）
  getCustomSources: () => ipcRenderer.invoke('get-custom-sources'),
  saveCustomSource: draft => ipcRenderer.invoke('save-custom-source',draft),
  deleteCustomSource: id => ipcRenderer.invoke('delete-custom-source',id),
  testCustomSource: draft => ipcRenderer.invoke('test-custom-source',draft),
  pickCustomSourcesImportFile: () => ipcRenderer.invoke('pick-custom-sources-import-file'),
  previewCustomSourcesImport: text => ipcRenderer.invoke('preview-custom-sources-import', text),
  fetchCustomSourcesImportUrl: url => ipcRenderer.invoke('fetch-custom-sources-import-url', url),
  importCustomSources: payload => ipcRenderer.invoke('import-custom-sources', payload),
  exportCustomSources: () => ipcRenderer.invoke('export-custom-sources'),
  getMediaSources: () => ipcRenderer.invoke('get-media-sources'),
  setBuiltinSourceEnabled: (id, enabled) => ipcRenderer.invoke('set-builtin-source-enabled', id, enabled),
  getSiteAuthStatus: () => ipcRenderer.invoke('get-site-auth-status'),
  openSiteAuthLogin: siteId => ipcRenderer.invoke('open-site-auth-login', siteId),
  logoutSiteAuth: siteId => ipcRenderer.invoke('logout-site-auth', siteId),
  onSiteAuthUpdated: cb => {
    const listener = (_event, status) => cb(status);
    ipcRenderer.on('site-auth-updated', listener);
    return () => ipcRenderer.removeListener('site-auth-updated', listener);
  },
  onMediaSourcesChanged: cb => {
    const listener = () => cb();
    ipcRenderer.on('media-sources-changed', listener);
    return () => ipcRenderer.removeListener('media-sources-changed', listener);
  },
  browseCategories: () => ipcRenderer.invoke('browse-categories'),
  browseList: (options) => ipcRenderer.invoke('browse-list', options),
  prewarmNewDramas: () => ipcRenderer.invoke('new-dramas-prewarm'),
  getNewDramaRecommendations: (options) => ipcRenderer.invoke('new-dramas-recommend', options),
  getNewDramaCalendar: (options) => ipcRenderer.invoke('new-dramas-calendar', options),
  onNewDramaCalendarUpdate: (cb) => {
    const listener = (_event, payload) => cb(payload);
    ipcRenderer.on('new-dramas-calendar-update', listener);
    return () => ipcRenderer.removeListener('new-dramas-calendar-update', listener);
  },
  getNewDramaReservations: (options) => ipcRenderer.invoke('new-dramas-reservations', options),
  playSeries: (payload) => ipcRenderer.invoke('play-series', payload),
  onNavigate: (cb) => {
    const listener = (_e, data) => cb(data);
    ipcRenderer.on('navigate', listener);
    return () => ipcRenderer.removeListener('navigate', listener);
  },

  // 播放器
  getSeriesProgress: () => ipcRenderer.invoke('get-series-progress'),
  warmSeriesProgress: (seriesId) => ipcRenderer.invoke('warm-series-progress', seriesId),
  getSeriesEpisodes: (seriesId) => ipcRenderer.invoke('get-series-episodes', seriesId),
  downloadSingleEpisode: (seriesId, vidIndex, quality, options) =>
    options === undefined
      ? ipcRenderer.invoke('download-single-episode', seriesId, vidIndex, quality)
      : ipcRenderer.invoke('download-single-episode', seriesId, vidIndex, quality, options),
  downloadFollowingEpisodes: (seriesId, vidIndex, quality, options) =>
    options === undefined
      ? ipcRenderer.invoke('download-following-episodes', seriesId, vidIndex, quality)
      : ipcRenderer.invoke('download-following-episodes', seriesId, vidIndex, quality, options),
  savePlaybackPosition: (seriesId, vidIndex, currentTime, metadata) =>
    ipcRenderer.invoke('save-playback-position', seriesId, vidIndex, currentTime, metadata),
  getPlaybackPosition: (seriesId) => ipcRenderer.invoke('get-playback-position', seriesId),

  // 观看记录
  getWatchHistory: () => ipcRenderer.invoke('get-watch-history'),
  refreshWatchHistory: (options) => ipcRenderer.invoke('refresh-watch-history', options),
  checkWatchHistoryItem: (seriesId) => ipcRenderer.invoke('check-watch-history-item', seriesId),
  acknowledgeWatchUpdates: (seriesId, snapshot) => ipcRenderer.invoke('acknowledge-watch-updates', seriesId, snapshot),
  onWatchHistoryUpdated: (cb) => {
    const listener = (_event, data) => cb(data);
    ipcRenderer.on('watch-history-updated', listener);
    return () => ipcRenderer.removeListener('watch-history-updated', listener);
  },
  onWatchHistoryProgress: (cb) => {
    const listener = (_event, data) => cb(data);
    ipcRenderer.on('watch-history-progress', listener);
    return () => ipcRenderer.removeListener('watch-history-progress', listener);
  },

  // 红果账号
  setProgressSync: (accountId, enabled) => ipcRenderer.invoke('set-progress-sync', accountId, enabled),
  uploadLocalHistory: (accountId, options) => (
    options === undefined
      ? ipcRenderer.invoke('upload-local-history', accountId)
      : ipcRenderer.invoke('upload-local-history', accountId, options)
  ),
  onAccountProgress: (cb) => {
    const listener = (_event, data) => cb(data);
    ipcRenderer.on('account-progress', listener);
    return () => ipcRenderer.removeListener('account-progress', listener);
  },
  getAccountStatus: () => ipcRenderer.invoke('get-account-status'),
  openAccountWebLogin: () => ipcRenderer.invoke('open-account-web-login'),
  startAccountLogin: () => ipcRenderer.invoke('start-account-login'),
  pollAccountLogin: (loginId) => ipcRenderer.invoke('poll-account-login', loginId),
  cancelAccountLogin: (loginId) => ipcRenderer.invoke('cancel-account-login', loginId),
  getAccountLoginRegions: () => ipcRenderer.invoke('get-account-login-regions'),
  sendAccountSmsCode: (payload) => ipcRenderer.invoke('send-account-sms-code', payload),
  loginAccountSms: (payload) => ipcRenderer.invoke('login-account-sms', payload),
  verifyAccountSmsMfa: () => ipcRenderer.invoke('verify-account-sms-mfa'),
  cancelAccountSmsLogin: () => ipcRenderer.invoke('cancel-account-sms-login'),
  logoutAccount: () => ipcRenderer.invoke('logout-account'),
  getAccountHistory: (options) => ipcRenderer.invoke('get-account-history', options),
  deleteAccountHistory: (seriesIds) => ipcRenderer.invoke('delete-account-history', seriesIds),
  getAccountFavorites: () => ipcRenderer.invoke('get-account-favorites'),
  getAccountFolderFavorites: (folderId, folderName) => ipcRenderer.invoke('get-account-folder-favorites', folderId, folderName),
  setAccountFavorite: (seriesId, favorite) => ipcRenderer.invoke('set-account-favorite', seriesId, favorite),
  getAccountFollows: (options) => ipcRenderer.invoke('get-account-follows', options),
  setAccountFollow: (seriesId, following) => ipcRenderer.invoke('set-account-follow', seriesId, following),
  moveAccountFavorite: (options) => ipcRenderer.invoke('move-account-favorite', options),
  createAccountFolder: (name) => ipcRenderer.invoke('create-account-folder', name),
  renameAccountFolder: (folderId, name) => ipcRenderer.invoke('rename-account-folder', folderId, name),
  deleteAccountFolders: (folderIds) => ipcRenderer.invoke('delete-account-folders', folderIds),
  getAccountLikes: (options) => ipcRenderer.invoke('get-account-likes', options),
  setSeriesLike: (options) => ipcRenderer.invoke('set-series-like', options),
  getAccountReservations: (options) => ipcRenderer.invoke('get-account-reservations', options),
  setSeriesReservation: (options) => ipcRenderer.invoke('set-series-reservation', options),
  deleteAccountReservations: (itemIds) => ipcRenderer.invoke('delete-account-reservations', itemIds),
  publishAccountInteraction: (options) => ipcRenderer.invoke('publish-account-interaction', options),
  likeAccountInteraction: (options) => ipcRenderer.invoke('like-account-interaction', options),
  deleteAccountInteraction: (options) => ipcRenderer.invoke('delete-account-interaction', options),
  getAccountMessageUnread: () => ipcRenderer.invoke('get-account-message-unread'),
  getAccountMessages: (options) => ipcRenderer.invoke('get-account-messages', options),
  getCreatorProfile: (userId) => ipcRenderer.invoke('get-creator-profile', userId),
  getCreatorWorks: (userId, cursor) => ipcRenderer.invoke('get-creator-works', userId, cursor),
  setFollowCreator: (options) => ipcRenderer.invoke('set-follow-creator', options),
  playAccountFavorite: (seriesId) => ipcRenderer.invoke('play-account-favorite', seriesId),
  playAccountHistory: (seriesId) => ipcRenderer.invoke('play-account-history', seriesId),
  onAccountUpdated: (cb) => {
    const listener = (_event, data) => cb(data);
    ipcRenderer.on('account-updated', listener);
    return () => ipcRenderer.removeListener('account-updated', listener);
  },

  // 一键合并
  getFfmpegStatus: () => ipcRenderer.invoke('get-ffmpeg-status'),
  inspectMergeSeries: (seriesId) => ipcRenderer.invoke('inspect-merge-series', seriesId),
  mergeSeries: (seriesId, outputName, options) => ipcRenderer.invoke('merge-series', seriesId, outputName, options),
  mergeSeriesBatch: (seriesIds, options) => ipcRenderer.invoke('merge-series-batch', seriesIds, options),
  cancelMergeBatch: () => ipcRenderer.invoke('cancel-merge-batch'),
  getMergeBatchStatus: () => ipcRenderer.invoke('get-merge-batch-status'),
  onMergeBatchProgress: (cb) => {
    const listener = (_e, data) => cb(data);
    ipcRenderer.on('merge-batch-progress', listener);
    return () => ipcRenderer.removeListener('merge-batch-progress', listener);
  },
  cancelMerge: (id) => ipcRenderer.invoke('cancel-merge', id),
  getMergeTasks: () => ipcRenderer.invoke('get-merge-tasks'),
  deleteMergeTask: (id) => ipcRenderer.invoke('delete-merge-task', id),
  clearMergeTasks: () => ipcRenderer.invoke('clear-merge-tasks'),
  onMergeProgress: (cb) => {
    const listener = (_e, data) => cb(data);
    ipcRenderer.on('merge-progress', listener);
    return () => ipcRenderer.removeListener('merge-progress', listener);
  },
  onMergeTaskAdded: (cb) => {
    const listener = (_e, data) => cb(data);
    ipcRenderer.on('merge-task-added', listener);
    return () => ipcRenderer.removeListener('merge-task-added', listener);
  },
  onMergeCompleted: (cb) => {
    const listener = (_e, data) => cb(data);
    ipcRenderer.on('merge-completed', listener);
    return () => ipcRenderer.removeListener('merge-completed', listener);
  },
  onMergeFailed: (cb) => {
    const listener = (_e, data) => cb(data);
    ipcRenderer.on('merge-failed', listener);
    return () => ipcRenderer.removeListener('merge-failed', listener);
  },

  // 设置
  selectFolder: () => ipcRenderer.invoke('select-folder'),
  getWindowLayout: () => ipcRenderer.invoke('get-window-layout'),
  setWindowLayout: (mode) => ipcRenderer.invoke('set-window-layout', mode),
  setWindowButtonsVisible: (visible) => ipcRenderer.invoke('set-window-buttons-visible', visible),
  changeWindowZoom: (direction) => ipcRenderer.invoke('change-window-zoom', direction),
  onInterfaceZoomChanged: (cb) => {
    const listener = (_event, zoom) => cb(zoom);
    ipcRenderer.on('interface-zoom-changed', listener);
    return () => ipcRenderer.removeListener('interface-zoom-changed', listener);
  },
  getAlwaysOnTop: () => ipcRenderer.invoke('get-always-on-top'),
  setAlwaysOnTop: (value) => ipcRenderer.invoke('set-always-on-top', value),
  setEpisodePanelOpen: (value) => ipcRenderer.invoke('set-episode-panel-open', value),
  getSettings: () => ipcRenderer.invoke('get-settings'),
  saveSettings: (settings) => ipcRenderer.invoke('save-settings', settings),
  detectHardwareEncoders: (options) => ipcRenderer.invoke('detect-hardware-encoders', options),
  onStorageError: (cb) => {
    const listener = (_e, data) => cb(data);
    ipcRenderer.on('storage-error', listener);
    return () => ipcRenderer.removeListener('storage-error', listener);
  },
  retrySaveStore: () => ipcRenderer.invoke('retry-save-store'),

  // 网络代理
  getProxyStatus: () => ipcRenderer.invoke('get-proxy-status'),
  testProxy: (draft) => ipcRenderer.invoke('test-proxy', draft),

  // 一键诊断、修复、断链重连与 SQLite 待同步队列
  relinkDownloads: (customDir) => ipcRenderer.invoke('relink-downloads', customDir),
  diagnoseLocalPlay: () => ipcRenderer.invoke('diagnose-local-play'),
  rotateDeviceFingerprint: () => ipcRenderer.invoke('rotate-device-fingerprint'),
  fixLoopbackProxy: () => ipcRenderer.invoke('fix-loopback-proxy'),
  openFirewallSettings: () => ipcRenderer.invoke('open-firewall-settings'),
  getHevcCache: () => ipcRenderer.invoke('hevc-cache-get'),
  setHevcCache: (entry) => ipcRenderer.invoke('hevc-cache-set', entry),
  getMediaStreamStats: () => ipcRenderer.invoke('media-stream-stats'),
  getSqliteStatus: () => ipcRenderer.invoke('sqlite-status'),
  listPendingSync: (kind) => ipcRenderer.invoke('sqlite-pending-list', kind),
  enqueuePendingSync: (item) => ipcRenderer.invoke('sqlite-pending-enqueue', item),
  flushPendingSync: () => ipcRenderer.invoke('sqlite-pending-flush'),

  // 下载管理
  getDownloadTasks: (options) => ipcRenderer.invoke('get-download-tasks', options),
  deleteTask: (taskId) => ipcRenderer.invoke('delete-task', taskId),
  deleteTasks: (taskIds) => ipcRenderer.invoke('delete-tasks', taskIds),

  // 文件清理
  deleteTaskWithFiles: (taskId, deleteFiles) => ipcRenderer.invoke('delete-task', taskId, { deleteFiles }),
  deleteTasksWithFiles: (taskIds, deleteFiles) => ipcRenderer.invoke('delete-tasks', taskIds, { deleteFiles }),
  deleteSeriesFiles: (seriesId, options) => ipcRenderer.invoke('delete-series-files', seriesId, options),
  deleteEpisodeFile: (seriesId, vidIndex) => ipcRenderer.invoke('delete-episode-file', seriesId, vidIndex),
  getStorageUsage: () => ipcRenderer.invoke('get-storage-usage'),
  deleteAllDownloaded: () => ipcRenderer.invoke('delete-all-downloaded'),
  stopDownload: (taskId) => ipcRenderer.invoke('stop-download', taskId),
  retryTask: (taskId) => ipcRenderer.invoke('retry-task', taskId),
  retryTasks: (taskIds) => ipcRenderer.invoke('retry-tasks', taskIds),
  openFolder: (taskId) => ipcRenderer.invoke('open-folder', taskId),
  openExportFolder: (dirPath) => ipcRenderer.invoke('open-export-folder', dirPath),
  showInFolder: (filePath) => ipcRenderer.invoke('show-in-folder', filePath),
  openEpisodeExternal: (seriesId, vidIndex) => ipcRenderer.invoke('open-episode-external', seriesId, vidIndex),

  // 一键启动 / 一键暂停 / 队列状态
  pauseAll: () => ipcRenderer.invoke('pause-all'),
  resumeAll: () => ipcRenderer.invoke('resume-all'),
  getQueueStatus: () => ipcRenderer.invoke('get-queue-status'),
  quitAppAfterDownloads: () => ipcRenderer.invoke('quit-app-after-downloads'),

  // 事件监听
  onDownloadProgress: (cb) => {
    const listener = (_e, data) => cb(data);
    ipcRenderer.on('download-progress', listener);
    return () => ipcRenderer.removeListener('download-progress', listener);
  },
  onDownloadTaskAdded: (cb) => {
    const listener = (_e, data) => cb(data);
    ipcRenderer.on('download-task-added', listener);
    return () => ipcRenderer.removeListener('download-task-added', listener);
  },
  onDownloadCompleted: (cb) => {
    const listener = (_e, data) => cb(data);
    ipcRenderer.on('download-completed', listener);
    return () => ipcRenderer.removeListener('download-completed', listener);
  },
  onDownloadFailed: (cb) => {
    const listener = (_e, data) => cb(data);
    ipcRenderer.on('download-failed', listener);
    return () => ipcRenderer.removeListener('download-failed', listener);
  },
  onDownloadStopped: (cb) => {
    const listener = (_e, data) => cb(data);
    ipcRenderer.on('download-stopped', listener);
    return () => ipcRenderer.removeListener('download-stopped', listener);
  },
  onDownloadQueueChanged: (cb) => {
    const listener = (_e, data) => cb(data);
    ipcRenderer.on('download-queue-changed', listener);
    return () => ipcRenderer.removeListener('download-queue-changed', listener);
  },
});

