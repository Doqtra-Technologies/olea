import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { notFound } from "next/navigation";
import { BookingLink, Button, Container, PageHero } from "@/components/ui";
import { getMenus, getWhatsOn } from "@/lib/content";

// Lets the page be re-rendered on request after a content edit clears the cache. Without it,
// the header's usePathname() has no <Suspense> to wait in and the re-render fails with a 500.
export const instant = false;

export async function generateStaticParams() {
  return (await getWhatsOn()).items.map((i) => ({ slug: i.slug }));
}

export async function generateMetadata({ params }: PageProps<"/whats-on/[slug]">): Promise<Metadata> {
  const { slug } = await params;
  const item = (await getWhatsOn()).items.find((i) => i.slug === slug);
  if (!item) return {};
  return {
    title: item.title,
    description: item.summary,
    // The wide banner suits link previews best; otherwise the poster.
    openGraph: {
      images: [item.banner ? { url: item.banner, alt: item.bannerAlt ?? item.title } : { url: item.image, alt: item.alt || item.title }],
    },
  };
}

export default async function WhatsOnItemPage({ params }: PageProps<"/whats-on/[slug]">) {
  const { slug } = await params;
  const [whatsOn, menus] = await Promise.all([getWhatsOn(), getMenus()]);
  const item = whatsOn.items.find((i) => i.slug === slug);
  if (!item) notFound();
  const menu = menus.find((m) => m.id === item.menu);
  const others = whatsOn.items.filter((i) => i.slug !== slug && !i.past);

  return (
    <>
      <PageHero
        eyebrow={item.category}
        title={item.title}
        back={{ href: "/whats-on", label: "What's On" }}
      />

      {item.banner && (
        <section className="bg-cream pt-10 sm:pt-16">
          <Container>
            <Image
              src={item.banner}
              alt={item.bannerAlt ?? ""}
              width={2000}
              height={800}
              loading="eager"
              fetchPriority="high"
              sizes="(min-width: 1280px) 1184px, 100vw"
              className="h-auto w-full shadow-xl"
            />
          </Container>
        </section>
      )}

      <section className="bg-cream py-16 text-ink sm:py-24">
        <Container className="grid gap-12 lg:grid-cols-12 lg:items-center">
          <div className="lg:col-span-7">
            {item.past && <p className="eyebrow mb-4 text-ink/50">Past event</p>}
            {item.date && <p className="eyebrow mb-4 text-leaf">{item.date}</p>}
            <p className="font-display text-2xl leading-relaxed sm:text-3xl">{item.summary}</p>
            {item.details && (
              <div className="mt-8 max-w-2xl space-y-4 leading-relaxed text-ink/80">
                {item.details.map((d) => (
                  <p key={d}>{d}</p>
                ))}
              </div>
            )}
            {menu && (
              <div className="mt-10 border-t border-ink/15 pt-8">
                <p className="eyebrow text-leaf">{menu.title}</p>
                {menu.price && <p className="mt-2 font-display text-3xl">{menu.price}</p>}
              </div>
            )}
            <div className="mt-10 flex flex-wrap gap-3">
              {item.past ? (
                <Button href="/whats-on" variant="outline" className="!text-forest-800 !border-forest-800 hover:!bg-forest-800 hover:!text-cream">
                  See upcoming events
                </Button>
              ) : (
                <BookingLink>{item.category === "Events" ? "Book your place" : "Book your table"}</BookingLink>
              )}
              {menu && !item.past && (
                <Button href={`/menu#${menu.id}`} variant="outline" className="!text-forest-800 !border-forest-800 hover:!bg-forest-800 hover:!text-cream">
                  {item.category === "Menus" ? `Explore our ${menu.label} menu` : "View the menu"}
                </Button>
              )}
            </div>
          </div>
          <div className="mx-auto w-full max-w-sm shadow-xl lg:col-span-4 lg:col-start-9 lg:max-w-none">
            <Image
              src={item.image}
              alt={item.alt}
              width={1200}
              height={1600}
              sizes="(min-width: 1024px) 30vw, 384px"
              className="h-auto w-full"
            />
          </div>
        </Container>
      </section>

      {others.length > 0 && (
        <section className="bg-forest-900 py-16">
          <Container>
            <h2 className="eyebrow font-medium text-white">More at Olea Social</h2>
            <div className="mt-8 grid gap-4 sm:grid-cols-2">
              {others.map((o) => (
                <Link key={o.slug} href={`/whats-on/${o.slug}`} className="group flex items-center gap-5 border border-white/10 p-4 hover:border-brass">
                  <div className="relative h-24 w-24 shrink-0 overflow-hidden">
                    <Image src={o.image} alt="" fill sizes="96px" className="object-cover" />
                  </div>
                  <div>
                    <p className="eyebrow text-[10px] text-leaf-light">{o.category}</p>
                    <p className="mt-1 font-display text-2xl text-cream group-hover:text-brass">{o.title}</p>
                  </div>
                </Link>
              ))}
            </div>
          </Container>
        </section>
      )}
    </>
  );
}
