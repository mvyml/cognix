import { useState } from 'react';
import { X, Check, Pipette } from 'lucide-react';
import type { ModelConfig } from './types';

interface SettingsModalProps {
  isClosing: boolean;
  closeSettings: () => void;
  apiKey: string;
  saveApiKey: (key: string) => void;
  clearApiKey: () => void;
  accentColor: string;
  updateAccent: (color: string) => void;
  favorites: string[];
  toggleFavorite: (id: string) => void;
  customSystemPrompt: string;
  setCustomSystemPrompt: (prompt: string) => void;
  defaultModelId: string;
  updateDefaultModel: (id: string) => void;
  models: ModelConfig[];
  messagesCount: number;
  clearMessages: () => void;
  systemPrompts: Record<string, string>;
}

const ACCENTS = [
  { name: 'Indigo', color: '#6366f1' },
  { name: 'Emerald', color: '#10b981' },
  { name: 'Rose', color: '#f43f5e' },
  { name: 'Amber', color: '#f59e0b' },
  { name: 'Cyan', color: '#06b6d4' },
  { name: 'Violet', color: '#8b5cf6' },
];

export function SettingsModal({
  isClosing,
  closeSettings,
  apiKey,
  saveApiKey,
  accentColor,
  updateAccent,
  favorites,
  toggleFavorite,
  customSystemPrompt,
  setCustomSystemPrompt,
  defaultModelId,
  updateDefaultModel,
  models,
  messagesCount,
  clearMessages,
  systemPrompts,
}: SettingsModalProps) {
  const [localApiKey, setLocalApiKey] = useState(apiKey);

  return (
    <div className={`modal-overlay settings-modal-overlay ${isClosing ? 'is-closing' : ''}`}>
      <div className={`settings-modal ${isClosing ? 'is-closing' : ''}`}>
        <div className="settings-modal-header">
          <h2>Settings</h2>
          <button className="icon-btn" onClick={closeSettings}>
            <X size={18} />
          </button>
        </div>

        <div className="settings-modal-content">
          {/* API Key Section */}
          <section className="settings-section">
            <h3>OpenRouter Connectivity</h3>
            <p>Manage your API connection securely.</p>
            <div className="settings-card">
              <div className="settings-row" style={{ gap: '10px' }}>
                <div className="settings-info" style={{ flex: 1 }}>
                  <span className="label">API Key</span>
                  <input
                    type="password"
                    value={localApiKey}
                    onChange={(e) => setLocalApiKey(e.target.value)}
                    onBlur={() => saveApiKey(localApiKey)}
                    placeholder="sk-or-v1-..."
                    style={{ width: '100%', marginTop: '6px', padding: '8px 10px', borderRadius: '4px', border: '1px solid var(--border-bright)', background: 'var(--bg-950)', color: 'var(--text-primary)', fontFamily: 'var(--font-mono)', fontSize: '13px' }}
                  />
                </div>
              </div>
            </div>
          </section>

          {/* Personalization Section */}
          <section className="settings-section">
            <h3>Personalization</h3>
            <p>Customize the look and feel of your workspace.</p>
            <div className="settings-card">
              <span className="label">Accent Color</span>
              <div className="accent-grid">
                {ACCENTS.map((a) => (
                  <button
                    key={a.color}
                    className={`accent-swatch ${accentColor === a.color ? 'active' : ''}`}
                    style={{ backgroundColor: a.color }}
                    onClick={() => updateAccent(a.color)}
                    title={a.name}
                  >
                    {accentColor === a.color && <Check size={14} />}
                  </button>
                ))}
                {/* Custom Color Picker */}
                <div className="custom-accent-wrapper">
                  <input
                    type="color"
                    id="custom-color-picker"
                    className="custom-color-input"
                    value={accentColor}
                    onChange={(e) => updateAccent(e.target.value)}
                  />
                  <button
                    className={`accent-swatch custom-trigger ${!ACCENTS.some((a) => a.color === accentColor) ? 'active' : ''}`}
                    style={{ backgroundColor: accentColor }}
                    onClick={() => document.getElementById('custom-color-picker')?.click()}
                    title="Pick custom color"
                  >
                    <Pipette size={14} />
                  </button>
                </div>
              </div>
              <div className="hex-input-wrapper">
                <span className="hex-hash">#</span>
                <input
                  type="text"
                  className="hex-input"
                  value={accentColor.replace('#', '')}
                  onChange={(e) => {
                    const val = e.target.value.replace(/[^0-9A-Fa-f]/g, '');
                    if (val.length <= 6) {
                      updateAccent(`#${val}`);
                    }
                  }}
                  placeholder="FFFFFF"
                />
              </div>
            </div>

            <div className="settings-card" style={{ marginTop: '16px' }}>
              <div className="settings-info">
                <span className="label">Favorite Models</span>
                <span className="sub-label" style={{ marginBottom: '8px' }}>Select models to pin to the top of your selector.</span>
                <div className="favorites-list" style={{ maxHeight: '150px', overflowY: 'auto' }}>
                  {models.map(m => (
                    <label key={`fav-${m.id}`} className="favorite-item" style={{ display: 'flex', alignItems: 'center', padding: '4px 0', fontSize: '13px', cursor: 'pointer' }}>
                      <input 
                        type="checkbox" 
                        checked={favorites.includes(m.id)}
                        onChange={() => toggleFavorite(m.id)}
                        style={{ cursor: 'pointer' }}
                      />
                      <span className={`provider-dot provider-${m.provider}`} style={{ margin: '0 8px' }} />
                      <span style={{ color: 'var(--text-secondary)' }}>{m.name}</span>
                    </label>
                  ))}
                </div>
              </div>
            </div>
          </section>

          {/* System Prompt Section */}
          <section className="settings-section">
            <h3>Intelligence</h3>
            <p>Define the default personality and rules for the AI.</p>
            <div className="settings-card">
              <div className="settings-info">
                <span className="label">Global System Prompt</span>
                <textarea
                  className="settings-textarea"
                  value={customSystemPrompt}
                  onChange={(e) => setCustomSystemPrompt(e.target.value)}
                  placeholder="Enter a custom system prompt..."
                  rows={4}
                />
                <button
                  className="btn-ghost-sm"
                  style={{ marginTop: '8px', alignSelf: 'flex-end' }}
                  onClick={() => setCustomSystemPrompt(systemPrompts.none)}
                >
                  Reset to Default
                </button>
              </div>
            </div>
            <div className="settings-card" style={{ marginTop: '16px' }}>
              <div className="settings-info">
                <span className="label">Default Model</span>
                <select
                  className="settings-select"
                  value={defaultModelId}
                  onChange={(e) => updateDefaultModel(e.target.value)}
                >
                  <option value="">-- No Default (Use Last) --</option>
                  {models.map(m => (
                    <option key={m.id} value={m.id}>{m.name}</option>
                  ))}
                </select>
              </div>
            </div>
          </section>

          {/* Data Management Section */}
          <section className="settings-section">
            <h3>Session & Data</h3>
            <p>Control your chat history and local data.</p>
            <div className="settings-card">
              <div className="settings-row">
                <div className="settings-info">
                  <span className="label">Chat History</span>
                  <span className="sub-label">
                    {messagesCount} messages in current session
                  </span>
                </div>
                <button
                  className="btn-ghost-sm"
                  onClick={clearMessages}
                >
                  Clear All
                </button>
              </div>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
