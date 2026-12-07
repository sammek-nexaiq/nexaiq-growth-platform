import { describe, expect, it } from "vitest";
import { extractLinks, htmlToText, isPrivateAddress, parseRobots, robotsAllows } from "@/lib/connectors/web";
import { mapStatus } from "@/lib/connectors/verifier";
import { candidateEmails, emailsOnPage, inferPattern, roleBucket, splitName } from "@/lib/research/contacts";
import { choosePages } from "@/lib/research/research";
import { quoteFound, sameUrl, verifyClaims, verifyPeople } from "@/lib/research/verify";
import { domainFromEmail } from "@/lib/discovery/normalize";

describe("web", () => {
  it("reduces HTML to visible text", () => {
    const t = htmlToText("<html><head><title>x</title><script>evil()</script></head><body><p>Hello&nbsp;&amp; welcome</p><style>p{}</style><div>Line&#8217;s two</div></body></html>");
    expect(t).toBe("Hello & welcome\nLine’s two");
  });
  it("extracts absolute links", () => {
    expect(extractLinks('<a href="/p">Products</a><a href="mailto:x@y">m</a><a href="https://o.test/a">A</a>', "https://s.test/")).toEqual([
      { href: "https://s.test/p", label: "Products" },
      { href: "https://o.test/a", label: "A" },
    ]);
  });
  it("follows robots.txt: own group first, longest match, allow wins ties", () => {
    const r = parseRobots("User-agent: *\nDisallow: /private\nAllow: /private/ok\n\nUser-agent: OtherBot\nDisallow: /");
    expect(robotsAllows(r, "/private/x")).toBe(false);
    expect(robotsAllows(r, "/private/ok/page")).toBe(true);
    expect(robotsAllows(r, "/")).toBe(true);
    const mine = parseRobots("User-agent: *\nAllow: /\n\nUser-agent: NexaIQResearchBot\nDisallow: /");
    expect(robotsAllows(mine, "/about")).toBe(false);
    expect(robotsAllows(parseRobots("User-agent: *\nDisallow: /*.pdf$"), "/a.pdf")).toBe(false);
  });
  it("refuses private and metadata addresses", () => {
    for (const ip of ["10.0.0.1", "127.0.0.1", "169.254.169.254", "172.20.1.1", "192.168.1.1", "::1", "fd00::1", "::ffff:127.0.0.1", "100.64.0.1"]) {
      expect(isPrivateAddress(ip), ip).toBe(true);
    }
    expect(isPrivateAddress("93.184.216.34")).toBe(false);
  });
});

describe("pages", () => {
  it("picks home, a product page and an about page on the same site", () => {
    const home = { url: "https://acme.test/", status: 200, html: "", text: "x", links: [
      { href: "https://other.test/products", label: "Products" },
      { href: "https://www.acme.test/catalog", label: "Shop" },
      { href: "https://acme.test/brochure.pdf", label: "About PDF" },
      { href: "https://acme.test/about-us", label: "About" },
    ] };
    expect(choosePages(home, 3)).toEqual(["https://acme.test/", "https://www.acme.test/catalog", "https://acme.test/about-us"]);
    expect(choosePages(home, 1)).toEqual(["https://acme.test/"]);
  });
});

describe("quote checks", () => {
  const pages = [{ url: "https://a.test/about", text: "We make  “single-use” curettes —\nfor clinics." }];
  it("matches across whitespace, curly quotes and dashes", () => {
    expect(quoteFound('We make "single-use" curettes - for clinics', pages[0].text)).toBe(true);
    expect(quoteFound("We make reusable curettes", pages[0].text)).toBe(false);
    expect(quoteFound("We", pages[0].text)).toBe(false); // too short to prove anything
  });
  it("needs the quote on the stated page", () => {
    const { kept, dropped } = verifyClaims(
      [{ url: "http://www.a.test/about/", quote: "single-use” curettes" }, { url: "https://a.test/", quote: "single-use” curettes" }],
      pages,
    );
    expect(kept).toHaveLength(1);
    expect(kept[0].url).toBe("https://a.test/about");
    expect(dropped).toHaveLength(1);
    expect(sameUrl("https://www.a.test/x/", "http://a.test/x")).toBe(true);
  });
  it("keeps only people printed on their page", () => {
    expect(verifyPeople([{ full_name: "Jane Roe", url: "https://a.test/about" }], [{ url: "https://a.test/about", text: "Team: Jane Roe, Buyer" }])).toHaveLength(1);
    expect(verifyPeople([{ full_name: "Nobody Here", url: "https://a.test/about" }], [{ url: "https://a.test/about", text: "Team: Jane Roe" }])).toHaveLength(0);
  });
});

describe("contacts", () => {
  it("buckets titles", () => {
    expect(roleBucket("Director of Global Sourcing")).toBe("sourcing");
    expect(roleBucket("Supply Chain Manager")).toBe("supply_chain");
    expect(roleBucket("CEO & Founder")).toBe("executive");
    expect(roleBucket("Office Assistant")).toBe("other");
  });
  it("infers the domain's pattern from a printed address", () => {
    expect(splitName("Dr. Anna-Lena Müller PhD")).toEqual({ first: "annalena", last: "muller" });
    expect(emailsOnPage("mail jdoe@acme.test or x@other.test", "acme.test")).toEqual(["jdoe@acme.test"]);
    expect(inferPattern(["jdoe@acme.test"], [{ full_name: "John Doe" }])).toBe("flast");
    expect(candidateEmails("Mary Major", "acme.test", "flast")).toEqual(["mmajor@acme.test"]);
    expect(candidateEmails("Mary Major", "acme.test", null)).toEqual(["mary.major@acme.test", "mmajor@acme.test", "mary@acme.test", "marymajor@acme.test"]);
    expect(candidateEmails("Prince", "acme.test", null)).toEqual([]);
  });
  it("maps verifier statuses", () => {
    expect(mapStatus("safe")).toBe("verified");
    expect(mapStatus("valid")).toBe("verified");
    expect(mapStatus("catch-all")).toBe("risky");
    expect(mapStatus("disposable")).toBe("invalid");
    expect(mapStatus("weird")).toBe("risky");
  });
  it("takes company domains from emails, not free mail", () => {
    expect(domainFromEmail("Support@WWW.Acme.com")).toBe("acme.com");
    expect(domainFromEmail("someone@gmail.com")).toBeNull();
    expect(domainFromEmail("not-an-email")).toBeNull();
  });
});
