import { Hero, LatestTokens, Metrics, Ticker } from "@/components/home/Top";
import { Faq, HowItWorks, IdentitySection, RecentLaunches, WalletCheck } from "@/components/home/Mid";
import { VaultSection } from "@/components/home/Vault";

export default function Home() {
  return (
    <main id="top">
      <Hero />
      <Ticker />
      <Metrics />
      <LatestTokens />
      <HowItWorks />
      <IdentitySection />
      <WalletCheck />
      <VaultSection />
      <RecentLaunches />
      <Faq />
    </main>
  );
}
