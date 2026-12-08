
"use client";

import dynamic from "next/dynamic";
import {
  useEffect,
  useState,
  useCallback,
  useRef,
} from "react";

import { getSupabaseAuthClient } from "../auth-client";

const AgStudio = dynamic(
  () =>
    import("ag-studio-react").then(
      (module) => module.AgStudio
    ),
  {
    ssr: false,
    loading: () => (
      <div className="flex h-full items-center justify-center text-stone-500">
        Loading AG Studio...
      </div>
    ),
  }
);

const STORAGE_KEY = "anchora_analytics_studio_v1";

type DatasetResponse = {
  generated_at: string;
  read_only: boolean;
  datasets: Record<string, Record<string, unknown>[]>;
};

export default function StudioClient() {
  // Dashboard data
  const [data, setData] = useState<{
    sources: {
      id: string;
      name: string;
      data: Record<string, unknown>[];
    }[];
  }>({ sources: [] });

  // Saved dashboard configuration
  const [savedState, setSavedState] = useState<any>(undefined);

  // Loading and error states
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [saveStatus, setSaveStatus] = useState(
    "Loading saved dashboard..."
  );

  // File input reference
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Load saved dashboard and live analytics
  useEffect(() => {
    async function loadAnalytics() {
      try {
        // Restore dashboard configuration
        const storedState = localStorage.getItem(STORAGE_KEY);

        if (storedState) {
          setSavedState(JSON.parse(storedState));
          setSaveStatus("Saved dashboard restored");
        } else {
          setSaveStatus("New dashboard");
        }

        // Get authenticated Supabase session
        const supabase = getSupabaseAuthClient();

        if (!supabase) {
          throw new Error("Supabase client unavailable.");
        }

        const {
          data: sessionData,
          error: sessionError,
        } = await supabase.auth.getSession();

        if (sessionError || !sessionData.session) {
          throw new Error(
            "Please log in with your coordinator account."
          );
        }

        // Fetch live analytics from FastAPI
        const apiUrl =
          process.env.NEXT_PUBLIC_API_URL ||
          "http://localhost:8000";

        const response = await fetch(
          `${apiUrl}/api/coordinator/analytics/datasets`,
          {
            headers: {
              Authorization: `Bearer ${sessionData.session.access_token}`,
            },
          }
        );

        if (!response.ok) {
          throw new Error(
            `Analytics API failed: HTTP ${response.status}`
          );
        }

        const result: DatasetResponse = await response.json();

        const names: Record<string, string> = {
          campaigns: "Campaigns",
          payments: "Payments",
          relief_requests: "Relief Requests",
          allocation_plans: "Allocation Plans",
          allocation_entries: "Allocation Entries",
          fulfillment_records: "Fulfilment Records",
          fulfillment_deliveries: "Fulfilment Deliveries",
        };

        // Convert API datasets into AG Studio sources
        setData({
          sources: Object.entries(result.datasets).map(
            ([id, rows]) => ({
              id,
              name: names[id] || id,
              data: rows,
            })
          ),
        });
      } catch (err) {
        setError(
          err instanceof Error
            ? err.message
            : "Could not load analytics."
        );
      } finally {
        setLoading(false);
      }
    }

    loadAnalytics();
  }, []);

  // Automatically save dashboard changes
  const handleStateUpdated = useCallback((event: any) => {
    try {
      if (!event?.state) {
        return;
      }

      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify(event.state)
      );

      setSaveStatus("All changes saved");
    } catch {
      setSaveStatus("Could not save dashboard");
    }
  }, []);

  // Export dashboard configuration
  const exportDashboard = useCallback(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);

      if (!saved) {
        alert("No saved dashboard configuration found.");
        return;
      }

      const blob = new Blob([saved], {
        type: "application/json",
      });

      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");

      link.href = url;
      link.download = "anchora-dashboard-backup.json";

      document.body.appendChild(link);
      link.click();
      link.remove();

      URL.revokeObjectURL(url);

      setSaveStatus("Dashboard backup exported");
    } catch {
      alert("Could not export dashboard configuration.");
    }
  }, []);

  // Import dashboard configuration
  const importDashboard = useCallback(
    async (event: React.ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0];

      if (!file) return;

      try {
        if (file.size > 2 * 1024 * 1024) {
          throw new Error("Backup file is too large.");
        }

        const content = await file.text();
        const parsed = JSON.parse(content);

        if (
          !parsed ||
          typeof parsed !== "object" ||
          Array.isArray(parsed)
        ) {
          throw new Error("Invalid dashboard configuration.");
        }

        // Restore imported dashboard state
        localStorage.setItem(
          STORAGE_KEY,
          JSON.stringify(parsed)
        );

        alert(
          "Dashboard backup imported successfully. Reloading..."
        );

        window.location.reload();
      } catch (err) {
        alert(
          err instanceof Error
            ? err.message
            : "Invalid dashboard backup file."
        );
      } finally {
        event.target.value = "";
      }
    },
    []
  );

  return (
    <div className="overflow-hidden rounded-xl border border-stone-200 bg-white shadow-sm">
      {/* Dashboard Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-stone-200 px-5 py-3">
        <div>
          <h2 className="font-semibold text-stone-800">
            Anchora Analytics Studio
          </h2>

          <p className="text-xs text-stone-500">
            Live coordinator analytics · Read-only data
          </p>

          <p className="mt-1 text-xs text-green-700">
            {saveStatus}
          </p>
        </div>

        {/* Export / Import Controls */}
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={exportDashboard}
            className="rounded-lg border border-stone-300 px-3 py-2 text-xs font-semibold text-stone-700 hover:bg-stone-100"
          >
            Export Dashboard
          </button>

          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="rounded-lg border border-stone-300 px-3 py-2 text-xs font-semibold text-stone-700 hover:bg-stone-100"
          >
            Import Dashboard
          </button>

          <input
            ref={fileInputRef}
            type="file"
            accept=".json,application/json"
            className="hidden"
            onChange={importDashboard}
          />

          <span className="rounded-full bg-green-50 px-3 py-1 text-xs font-semibold text-green-800">
            Live data
          </span>
        </div>
      </div>

      {/* Loading State */}
      {loading && (
        <p className="p-6 text-sm text-stone-500">
          Loading live analytics...
        </p>
      )}

      {/* Error State */}
      {error && (
        <p
          role="alert"
          className="p-6 text-sm text-red-600"
        >
          {error}
        </p>
      )}

      {/* AG Studio */}
      {!loading && !error && (
        <div
          className="w-full"
          style={{
            height: "calc(100vh - 230px)",
            minHeight: "680px",
          }}
        >
          <AgStudio
            data={data}
            mode="edit"
            initialState={savedState}
            onStateUpdated={handleStateUpdated}
          />
        </div>
      )}
    </div>
  );
}
