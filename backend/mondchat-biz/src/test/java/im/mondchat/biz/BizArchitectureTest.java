package im.mondchat.biz;

import static com.tngtech.archunit.core.domain.JavaClass.Predicates.resideInAPackage;
import static com.tngtech.archunit.core.domain.JavaClass.Predicates.simpleName;
import static com.tngtech.archunit.lang.syntax.ArchRuleDefinition.classes;
import static com.tngtech.archunit.lang.syntax.ArchRuleDefinition.noClasses;
import static com.tngtech.archunit.lang.syntax.ArchRuleDefinition.noFields;
import static com.tngtech.archunit.library.GeneralCodingRules.NO_CLASSES_SHOULD_ACCESS_STANDARD_STREAMS;
import static com.tngtech.archunit.library.dependencies.SlicesRuleDefinition.slices;

import com.baomidou.mybatisplus.annotation.TableName;
import com.tngtech.archunit.core.importer.ImportOption;
import com.tngtech.archunit.junit.AnalyzeClasses;
import com.tngtech.archunit.junit.ArchTest;
import com.tngtech.archunit.lang.ArchRule;
import org.springframework.beans.factory.annotation.Autowired;

@AnalyzeClasses(packages = "im.mondchat.biz", importOptions = ImportOption.DoNotIncludeTests.class)
class BizArchitectureTest {

    @ArchTest
    static final ArchRule controllers_do_not_access_mappers_or_entities = noClasses()
            .that()
            .resideInAPackage("..controller..")
            .should()
            .dependOnClassesThat()
            .resideInAnyPackage("..mapper..", "..entity..")
            .because("Controllers must call services and expose DTO records instead of mappers or entities.");

    @ArchTest
    static final ArchRule no_autowired_field_injection = noFields()
            .should()
            .beAnnotatedWith(Autowired.class)
            .because("Use constructor injection instead of @Autowired field injection.");

    @ArchTest
    static final ArchRule no_standard_streams = NO_CLASSES_SHOULD_ACCESS_STANDARD_STREAMS.because(
            "Use SLF4J loggers instead of System.out, System.err, or Throwable.printStackTrace().");

    // Grandfather the two pre-existing cross-slice edges until Phase 2 package cleanup; block all new cycles.
    @ArchTest
    static final ArchRule top_level_packages_are_cycle_free = slices().matching("im.mondchat.biz.(*)..")
            .should()
            .beFreeOfCycles()
            .ignoreDependency(
                    resideInAPackage("im.mondchat.biz.auth").and(simpleName("CurrentAccountArgumentResolver")),
                    resideInAPackage("im.mondchat.biz.service.."))
            .ignoreDependency(
                    resideInAPackage("im.mondchat.biz.dto.."),
                    resideInAPackage("im.mondchat.biz.service.media").and(simpleName("ImageRules")))
            .because("Top-level packages under im.mondchat.biz must stay free of new dependency cycles.");

    @ArchTest
    static final ArchRule entities_declare_table_name = classes()
            .that()
            .resideInAPackage("..entity..")
            .and()
            .areTopLevelClasses()
            .should()
            .beAnnotatedWith(TableName.class)
            .because("Top-level persistence entities under entity.. must declare @TableName.");
}
