import { SERVICE_CATALOG, serviceIcons } from "../platform/serviceCatalog";

export default function ServiceNavigation() {
  return <section className="service-navigation" aria-label="Services">
    <span className="section-label">SERVICES</span>
    <nav>
      {SERVICE_CATALOG.map((service) => {
        const Icon = serviceIcons[service.id];
        if (service.status === "active") {
          return <a className="nav-item active" href={service.route} key={service.id} title={service.description}>
            <Icon size={18} /><span>{service.label}</span>
          </a>;
        }
        return <span className="nav-item service-planned" aria-disabled="true" key={service.id} title={service.description}>
          <Icon size={18} /><span>{service.label}</span><span className="nav-count">Soon</span>
        </span>;
      })}
    </nav>
  </section>;
}
