package im.mondchat.dispatch;

import static com.tngtech.archunit.lang.syntax.ArchRuleDefinition.noClasses;
import static com.tngtech.archunit.lang.syntax.ArchRuleDefinition.noFields;
import static com.tngtech.archunit.library.Architectures.layeredArchitecture;
import static com.tngtech.archunit.library.GeneralCodingRules.NO_CLASSES_SHOULD_ACCESS_STANDARD_STREAMS;
import static com.tngtech.archunit.library.dependencies.SlicesRuleDefinition.slices;

import com.tngtech.archunit.core.importer.ImportOption;
import com.tngtech.archunit.junit.AnalyzeClasses;
import com.tngtech.archunit.junit.ArchTest;
import com.tngtech.archunit.lang.ArchRule;
import org.springframework.beans.factory.annotation.Autowired;

@AnalyzeClasses(packages = "im.mondchat.dispatch", importOptions = ImportOption.DoNotIncludeTests.class)
class DispatchArchitectureTest {
    @ArchTest
    static final ArchRule service_is_framework_free = com.tngtech.archunit.lang.syntax.ArchRuleDefinition.noClasses()
            .that()
            .resideInAPackage("..service..")
            .should()
            .dependOnClassesThat()
            .resideInAnyPackage(
                    "..access..",
                    "..runtime..",
                    "..config..",
                    "io.netty..",
                    "io.grpc..",
                    "reactor..",
                    "com.google.protobuf..",
                    "org.springframework..",
                    "im.mondchat.common..");

    @ArchTest
    static final ArchRule access_does_not_reach_runtime_repository_or_auth =
            com.tngtech.archunit.lang.syntax.ArchRuleDefinition.noClasses()
                    .that()
                    .resideInAPackage("..access..")
                    .should()
                    .dependOnClassesThat()
                    .resideInAnyPackage("..runtime..", "..repository..", "..auth..");

    @ArchTest
    static final ArchRule route_api_stays_plain = com.tngtech.archunit.lang.syntax.ArchRuleDefinition.noClasses()
            .that()
            .resideInAPackage("im.mondchat.dispatch.repository.route")
            .should()
            .dependOnClassesThat()
            .resideInAnyPackage("..service..", "..access..", "..runtime..", "..config..");

    @ArchTest
    static final ArchRule redis_adapter_does_not_reach_business_packages =
            com.tngtech.archunit.lang.syntax.ArchRuleDefinition.noClasses()
                    .that()
                    .resideInAPackage("im.mondchat.dispatch.repository.route.redis")
                    .should()
                    .dependOnClassesThat()
                    .resideInAnyPackage("..service..", "..access..", "..runtime..");

    @ArchTest
    static final ArchRule auth_does_not_depend_on_other_dispatch_packages =
            com.tngtech.archunit.lang.syntax.ArchRuleDefinition.noClasses()
                    .that()
                    .resideInAPackage("..auth..")
                    .should()
                    .dependOnClassesThat()
                    .resideInAnyPackage("..service..", "..access..", "..runtime..", "..repository..", "..config..");

    @ArchTest
    static final ArchRule common_proto_types_stay_in_access =
            com.tngtech.archunit.lang.syntax.ArchRuleDefinition.noClasses()
                    .that()
                    .resideOutsideOfPackage("im.mondchat.dispatch.access..")
                    .should()
                    .dependOnClassesThat()
                    .resideInAPackage("im.mondchat.common..");

    @ArchTest
    static final ArchRule runtime_is_not_injected_into_other_layers =
            com.tngtech.archunit.lang.syntax.ArchRuleDefinition.noClasses()
                    .that()
                    .resideInAnyPackage("..access..", "..service..", "..repository..", "..auth..")
                    .should()
                    .dependOnClassesThat()
                    .resideInAPackage("..runtime..");

    @ArchTest
    static final ArchRule top_level_packages_are_cycle_free =
            slices().matching("im.mondchat.dispatch.(*)..").should().beFreeOfCycles();

    @ArchTest
    static final ArchRule layers_follow_the_dependency_table = layeredArchitecture()
            .consideringOnlyDependenciesInLayers()
            .optionalLayer("Auth")
            .definedBy("im.mondchat.dispatch.auth..")
            .optionalLayer("Route")
            .definedBy("im.mondchat.dispatch.repository.route")
            .optionalLayer("RouteRedis")
            .definedBy("im.mondchat.dispatch.repository.route.redis")
            .optionalLayer("Service")
            .definedBy("im.mondchat.dispatch.service..")
            .optionalLayer("Access")
            .definedBy("im.mondchat.dispatch.access..")
            .optionalLayer("Runtime")
            .definedBy("im.mondchat.dispatch.runtime..")
            .optionalLayer("Config")
            .definedBy("im.mondchat.dispatch.config..")
            .whereLayer("Route")
            .mayOnlyBeAccessedByLayers("Service", "RouteRedis", "Config")
            .whereLayer("Auth")
            .mayOnlyBeAccessedByLayers("Service", "Config")
            .whereLayer("Service")
            .mayOnlyBeAccessedByLayers("Access", "Runtime", "Config")
            .whereLayer("Access")
            .mayOnlyBeAccessedByLayers("Runtime", "Config")
            .whereLayer("Runtime")
            .mayOnlyBeAccessedByLayers("Config");

    @ArchTest
    static final ArchRule dispatch_has_no_database_dependencies = noClasses()
            .should()
            .dependOnClassesThat()
            .resideInAnyPackage(
                    "java.sql..",
                    "javax.sql..",
                    "org.postgresql..",
                    "org.apache.ibatis..",
                    "com.baomidou..",
                    "com.mongodb..",
                    "org.springframework.jdbc..",
                    "org.springframework.data.mongodb..",
                    "jakarta.persistence..",
                    "org.hibernate..",
                    "com.zaxxer.hikari..",
                    "org.flywaydb..")
            .because("Dispatch must never access PostgreSQL, MyBatis, JDBC, or MongoDB; Biz owns all persistence.");

    @ArchTest
    static final ArchRule no_autowired_field_injection = noFields()
            .should()
            .beAnnotatedWith(Autowired.class)
            .because("Use constructor injection instead of @Autowired field injection.");

    @ArchTest
    static final ArchRule no_standard_streams = NO_CLASSES_SHOULD_ACCESS_STANDARD_STREAMS.because(
            "Use SLF4J loggers instead of System.out, System.err, or Throwable.printStackTrace().");
}
