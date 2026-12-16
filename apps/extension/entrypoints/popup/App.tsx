import { SettingsIcon } from "lucide-react";
import { Button } from "@workspace/ui/components/button";
import { Logo } from "@workspace/ui/components/logo";
import { useStorageValue } from "@/hooks/use-storage-value";
import { DATA_CONSENT_KEY, hasDataConsent } from "@/lib/data-consent";
import { DataConsent } from "./data-consent";
import { Home } from "./home";
import { openWeb } from "./lib/open-web";

/** The popup: one screen, after the data disclosure; the website does the rest. */
export default function App() {
  const consented = useStorageValue(DATA_CONSENT_KEY, hasDataConsent);
  return (
    <>
      <header className="flex h-13 shrink-0 items-center gap-2 border-b px-3">
        <Logo className="text-sm" />
        <Button
          variant="ghost"
          size="icon-sm"
          className="ml-auto"
          aria-label="Settings"
          onClick={() => void openWeb("/settings")}
        >
          <SettingsIcon />
        </Button>
      </header>
      <main className="min-h-0 flex-1 overflow-y-auto bg-muted/40 p-4 text-sm">
        {consented === true && <Home />}
        {consented === false && <DataConsent />}
      </main>
    </>
  );
}
