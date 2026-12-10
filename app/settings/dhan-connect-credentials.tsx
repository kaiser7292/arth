import { TotpBrokerCredentials, type TotpCredentialsConfig } from "@/components/broker/TotpBrokerCredentials";
import { clearDhanCredentials, connectDhan, getDhanCredentials } from "@/services/dhan-connect";

const config: TotpCredentialsConfig = {
  broker: "dhan",
  name: "Dhan",
  idField: {
    label: "Client ID",
    placeholder: "Your Dhan client ID",
    hint: "The number on your Dhan profile, the one you log in with.",
    vaultAs: "clientId",
  },
  pinHint: "The PIN you log in to Dhan with.",
  load: async () => {
    const c = await getDhanCredentials();
    return c ? { id: c.clientId, pin: c.pin, totpSecret: c.totpSecret } : null;
  },
  connect: (clientId, pin, totpSecret) => connectDhan({ clientId, pin, totpSecret }),
  clear: clearDhanCredentials,
};

export default function DhanCredentialsScreen() {
  return <TotpBrokerCredentials config={config} />;
}
