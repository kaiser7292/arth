import { TotpBrokerCredentials, type TotpCredentialsConfig } from "@/components/broker/TotpBrokerCredentials";
import { clearUpstoxCredentials, connectUpstox, getUpstoxCredentials } from "@/services/upstox-connect";

const config: TotpCredentialsConfig = {
  broker: "upstox",
  name: "Upstox",
  idField: {
    label: "API key",
    placeholder: "From your Upstox app",
    hint: "On Upstox's developer apps page, open your app and copy its API Key. Arth doesn't need the secret.",
    vaultAs: "apiKey",
  },
  pinHint: "The 6-digit PIN you log in to Upstox with.",
  pinDigits: 6,
  load: async () => {
    const c = await getUpstoxCredentials();
    return c ? { id: c.apiKey, pin: c.pin, totpSecret: c.totpSecret } : null;
  },
  connect: (apiKey, pin, totpSecret) => connectUpstox({ apiKey, pin, totpSecret }),
  clear: clearUpstoxCredentials,
};

export default function UpstoxCredentialsScreen() {
  return <TotpBrokerCredentials config={config} />;
}
