/* agent.js — endpoints /api/agent/* (agent IA Mistral, voir API.md §2 « Agent IA »).
   Toute la logique métier reste serveur ; ici que des appels HTTP comme les autres modules. */
import { apiGet, apiPost, qs } from './client.js';

export const agentChats = () => apiGet('/api/agent/chats');
export const agentChatGet = (chatId) => apiGet('/api/agent/chat' + qs({ chat_id: chatId }));
export const agentSend = (chatId, message) => apiPost('/api/agent/chat', { chat_id: chatId || undefined, message });
export const agentConfirm = (pendingId, approved) => apiPost('/api/agent/confirm', { pending_id: pendingId, approved });
export const agentDeleteChat = (chatId) => apiPost('/api/agent/chat/delete', { chat_id: chatId });
export const agentRenameChat = (chatId, title) => apiPost('/api/agent/chat/rename', { chat_id: chatId, title });
export const agentChatNew = (title) => apiPost('/api/agent/chat/new', { title });
export const agentStop = (chatId) => apiPost('/api/agent/stop', { chat_id: chatId });
export const agentProgress = (chatId) => apiGet('/api/agent/progress' + qs({ chat_id: chatId }));
export const agentSettingsGet = () => apiGet('/api/agent/settings');
/** apiKey vide = garder la clé existante ; clearKey=true pour l'effacer. */
export const agentSettingsSave = ({ apiKey, model, clearKey }) =>
	apiPost('/api/agent/settings', { api_key: apiKey || undefined, model: model || undefined, clear_key: clearKey ? true : undefined });
export const agentTest = () => apiPost('/api/agent/test', {});
