import {
  apiAgentChats, apiAgentChatGet, apiAgentChat, apiAgentChatDelete, apiAgentChatRename, apiAgentChatNew,
  apiAgentConfirm, apiAgentStop, apiAgentProgress,
  apiAgentSettingsGet, apiAgentSettingsPost, apiAgentTest,
} from '../controllers/agentController.js';

export function registerAgentRoutes(app) {
  app.get('/api/agent/chats', apiAgentChats);
  app.get('/api/agent/chat', apiAgentChatGet);
  app.post('/api/agent/chat', apiAgentChat);
  app.post('/api/agent/chat/new', apiAgentChatNew);
  app.post('/api/agent/chat/delete', apiAgentChatDelete);
  app.post('/api/agent/chat/rename', apiAgentChatRename);
  app.post('/api/agent/confirm', apiAgentConfirm);
  app.post('/api/agent/stop', apiAgentStop);
  app.get('/api/agent/progress', apiAgentProgress);
  app.get('/api/agent/settings', apiAgentSettingsGet);
  app.post('/api/agent/settings', apiAgentSettingsPost);
  app.post('/api/agent/test', apiAgentTest);
}
