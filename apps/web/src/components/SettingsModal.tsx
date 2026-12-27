import type {
  ByokVendor,
  ModelRole,
  ModelRoutingPreferences,
  ThemePreference,
  UserPreferences,
  UserProfile,
} from "@curricula/core";
import { Check, KeyRound, LogOut, Moon, Sun, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { type AuthMode, api, type PreferencesResponse } from "../lib/api";
import { applyThemeToDocument } from "../lib/format";
import { defaultModelForVendor, MODEL_OPTIONS_BY_VENDOR, VENDORS } from "../lib/models";
import { Modal } from "./Modal";
import type { ToastTone } from "./Toast";
import { ModalFooter } from "./UiHelpers";

export interface SettingsModalProps {
  open: boolean;
  onClose: () => void;
  preferences: UserPreferences;
  configuredProviders: Record<ByokVendor, boolean>;
  keyHints: Partial<Record<ByokVendor, string>>;
  user: UserProfile | null;
  authMode: AuthMode;
  onSaved: (next: PreferencesResponse) => void;
  onSignOut: () => Promise<void>;
  onNotify: (message: string, tone?: ToastTone) => void;
}

const ROLE_META: ReadonlyArray<{ role: ModelRole; label: string; hint: string }> = [
  { role: "tutor", label: "Tutor", hint: "Guides dialogue and evaluates your explanations" },
  { role: "critic", label: "Critic", hint: "Independently verifies tutor replies before display" },
  {
    role: "generator",
    label: "Generator",
    hint: "Builds plans, flashcards, quizzes, and practice",
  },
];

export function SettingsModal({
  open,
  onClose,
  preferences,
  configuredProviders,
  keyHints,
  user,
  authMode,
  onSaved,
  onSignOut,
  onNotify,
}: SettingsModalProps) {
  const [theme, setTheme] = useState<ThemePreference>(preferences.theme);
  const [routes, setRoutes] = useState<ModelRoutingPreferences>(preferences.routes);
  const [fsrsRetention, setFsrsRetention] = useState(preferences.fsrsRetention);
  const [dailyNewCards, setDailyNewCards] = useState(preferences.dailyNewCards);
  const [keyDrafts, setKeyDrafts] = useState<Partial<Record<ByokVendor, string>>>({});
  const [clearedKeys, setClearedKeys] = useState<Partial<Record<ByokVendor, boolean>>>({});
  const [saving, setSaving] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const wasOpenRef = useRef(false);

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      setTheme(preferences.theme);
      setRoutes(preferences.routes);
      setFsrsRetention(preferences.fsrsRetention);
      setDailyNewCards(preferences.dailyNewCards);
      setKeyDrafts({});
      setClearedKeys({});
    }
    wasOpenRef.current = open;
  }, [open, preferences]);

  const handleThemeSelect = async (nextTheme: "light" | "dark") => {
    setTheme(nextTheme);
    applyThemeToDocument(nextTheme);
    try {
      onSaved(await api.updatePreferences({ theme: nextTheme }));
    } catch {
      onNotify("Could not save appearance preference.", "error");
    }
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      const apiKeys: Partial<Record<ByokVendor, string | null>> = {};
      for (const vendor of VENDORS) {
        if (clearedKeys[vendor.id]) apiKeys[vendor.id] = null;
        else if (keyDrafts[vendor.id]?.trim())
          apiKeys[vendor.id] = keyDrafts[vendor.id]?.trim() ?? "";
      }
      const updated = await api.updatePreferences({
        theme,
        routes,
        fsrsRetention,
        dailyNewCards,
        ...(Object.keys(apiKeys).length > 0 ? { apiKeys } : {}),
      });
      applyThemeToDocument(updated.preferences.theme);
      onSaved(updated);
      onNotify("Settings saved.", "success");
      onClose();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "Could not save settings.", "error");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Settings"
      subtitle="Appearance, API keys, and model routing"
      maxWidthClass="max-w-xl"
      footer={
        <ModalFooter
          onCancel={onClose}
          onConfirm={() => void handleSave()}
          confirmLabel={saving ? "Saving..." : "Save Settings"}
          busy={saving}
        />
      }
    >
      <div className="space-y-6">
        <section className="space-y-2.5">
          <h3 className="section-label">Appearance</h3>
          <div className="grid grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={() => void handleThemeSelect("light")}
              aria-pressed={theme !== "dark"}
              className={`chip-btn min-h-[44px] justify-center text-sm ${theme !== "dark" ? "chip-btn-active" : ""}`}
            >
              <Sun className="h-4 w-4" aria-hidden="true" />
              Warm Parchment
            </button>
            <button
              type="button"
              onClick={() => void handleThemeSelect("dark")}
              aria-pressed={theme === "dark"}
              className={`chip-btn min-h-[44px] justify-center text-sm ${theme === "dark" ? "chip-btn-active" : ""}`}
            >
              <Moon className="h-4 w-4" aria-hidden="true" />
              Study Lamp
            </button>
          </div>
        </section>

        <section className="space-y-3">
          <div>
            <h3 className="section-label">AI Provider Keys</h3>
            <p className="mt-0.5 text-xs text-[var(--ink-muted)]">
              Stored privately for your account and masked after saving.
            </p>
          </div>
          <div className="space-y-3">
            {VENDORS.map((vendor) => {
              const isConfigured = configuredProviders[vendor.id] && !clearedKeys[vendor.id];
              const hint = keyHints[vendor.id];
              const inputId = `api-key-${vendor.id}`;
              return (
                <div key={vendor.id} className="recessed-panel p-3">
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                    <label
                      htmlFor={inputId}
                      className="inline-flex items-center gap-1.5 text-sm font-medium"
                    >
                      <KeyRound
                        className="h-3.5 w-3.5 text-[var(--ink-muted)]"
                        aria-hidden="true"
                      />
                      {vendor.label}
                    </label>
                    <div className="flex items-center gap-2">
                      {isConfigured ? (
                        <>
                          <span className="badge badge-mastered">
                            <Check className="h-3 w-3" aria-hidden="true" />
                            {hint ? `Saved (${hint})` : "Saved"}
                          </span>
                          <button
                            type="button"
                            onClick={() => {
                              setClearedKeys((prev) => ({ ...prev, [vendor.id]: true }));
                              setKeyDrafts((prev) => ({ ...prev, [vendor.id]: "" }));
                            }}
                            className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-[var(--status-alert)] hover:bg-[var(--status-alert-soft)]"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                            Clear
                          </button>
                        </>
                      ) : (
                        <span className="text-xs text-[var(--ink-muted)]">
                          {clearedKeys[vendor.id] ? "Will remove on save" : "Not set"}
                        </span>
                      )}
                    </div>
                  </div>
                  <input
                    id={inputId}
                    type="password"
                    autoComplete="off"
                    value={keyDrafts[vendor.id] ?? ""}
                    onChange={(e) => {
                      const val = e.target.value;
                      setKeyDrafts((prev) => ({ ...prev, [vendor.id]: val }));
                      if (val.trim()) setClearedKeys((prev) => ({ ...prev, [vendor.id]: false }));
                    }}
                    placeholder={isConfigured ? "Enter new key to replace" : vendor.placeholder}
                    className="field-input h-11 w-full px-3 text-sm"
                  />
                </div>
              );
            })}
          </div>
        </section>

        <section className="space-y-3">
          <div>
            <h3 className="section-label">Model Routing</h3>
            <p className="mt-0.5 text-xs text-[var(--ink-muted)]">
              Pairing different models for Tutor and Critic enables independent cross-model checks.
            </p>
          </div>
          <div className="space-y-2.5">
            {ROLE_META.map(({ role, label, hint }) => {
              const route = routes[role];
              const catalog = MODEL_OPTIONS_BY_VENDOR[route.provider];
              const hasModel = catalog.some((m) => m.id === route.model);
              return (
                <div key={role} className="recessed-panel p-3">
                  <div className="mb-2">
                    <div className="text-sm font-medium">{label}</div>
                    <div className="text-xs text-[var(--ink-muted)]">{hint}</div>
                  </div>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <select
                      aria-label={`${label} provider`}
                      value={route.provider}
                      onChange={(e) => {
                        const nextProvider = e.target.value as ByokVendor;
                        setRoutes((prev) => ({
                          ...prev,
                          [role]: {
                            provider: nextProvider,
                            model: defaultModelForVendor(nextProvider, role),
                          },
                        }));
                      }}
                      className="field-input h-11 w-full px-3 text-sm"
                    >
                      {VENDORS.map((vendor) => (
                        <option key={vendor.id} value={vendor.id}>
                          {vendor.label}
                        </option>
                      ))}
                    </select>
                    <select
                      aria-label={`${label} model`}
                      value={route.model}
                      onChange={(e) =>
                        setRoutes((prev) => ({
                          ...prev,
                          [role]: { ...prev[role], model: e.target.value },
                        }))
                      }
                      className="field-input h-11 w-full px-3 text-sm"
                    >
                      {!hasModel ? <option value={route.model}>{route.model}</option> : null}
                      {catalog.map((option) => (
                        <option key={option.id} value={option.id}>
                          {option.label} — {option.note}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        <section className="space-y-2.5">
          <h3 className="section-label">Review Pacing</h3>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <label
                htmlFor="retention-select"
                className="text-xs font-medium text-[var(--ink-secondary)]"
              >
                Target recall retention
              </label>
              <select
                id="retention-select"
                value={String(fsrsRetention)}
                onChange={(e) => setFsrsRetention(Number(e.target.value))}
                className="field-input h-11 w-full px-3 text-sm"
              >
                <option value="0.8">80% (Lighter review load)</option>
                <option value="0.85">85% (Balanced)</option>
                <option value="0.9">90% (Recommended)</option>
                <option value="0.95">95% (High retention)</option>
              </select>
            </div>
            <div className="space-y-1">
              <label
                htmlFor="daily-new-cards"
                className="text-xs font-medium text-[var(--ink-secondary)]"
              >
                New cards per day
              </label>
              <input
                id="daily-new-cards"
                type="number"
                min={1}
                max={100}
                value={dailyNewCards}
                onChange={(e) =>
                  setDailyNewCards(Math.min(100, Math.max(1, Number(e.target.value) || 1)))
                }
                className="field-input h-11 w-full px-3 text-sm"
              />
            </div>
          </div>
        </section>

        <section className="recessed-panel flex flex-wrap items-center justify-between gap-3 p-3.5">
          <div className="min-w-0">
            <div className="section-label">Account</div>
            <div className="mt-0.5 truncate text-sm font-medium">
              {user?.displayName || user?.username || "Personal Study Space"}
            </div>
          </div>
          {authMode === "discord" ? (
            <button
              type="button"
              disabled={signingOut}
              onClick={async () => {
                setSigningOut(true);
                try {
                  await onSignOut();
                  onClose();
                } finally {
                  setSigningOut(false);
                }
              }}
              className="btn-secondary px-3.5 text-sm text-[var(--status-alert)]"
            >
              <LogOut className="h-4 w-4" aria-hidden="true" />
              {signingOut ? "Signing out..." : "Sign Out"}
            </button>
          ) : (
            <span className="badge badge-muted">Local workspace</span>
          )}
        </section>
      </div>
    </Modal>
  );
}
